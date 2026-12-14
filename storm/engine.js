// The /storm and /snowball engine.
//
// Everything that scales with intensity runs on the GPU (WebGL2):
//   * flakes and debris are particles updated with transform feedback; their
//     state never leaves the GPU,
//   * wind is a small fluid sim (advect, relax to ambient gusts/eddies,
//     pressure projection),
//   * snow piles are a heightfield atlas: one row per page element, fed by a
//     deposit pass where landing particles add height.
// The CPU only reads element rectangles (~100/frame), packs a few small
// uniform/texture uploads and steps a handful of snowballs. It never reads
// anything back from the GPU, so the page stays responsive however hard the
// GPU is working, and `/storm off` always gets through.

import * as G from './gl.js';
import * as S from './shaders.js';
import { Surfaces, MAX_ROWS, ATLAS_W } from './surfaces.js';
import { Snowballs } from './snowball.js';

const STRIDE = 32; // bytes per particle (2 x vec4)
const FLAKE_CAP = 3000000;
const MAX_INTENSITY = 30;
const DEFAULT_INTENSITY = 4;
const WIND_PX_S = { light: 40, normal: 85, strong: 170, fierce: 300 };
const SOFTWARE_DEBRIS_CAP = 2048;
const SOFTWARE_FLAKE_CAP = 6000;

// ---------------------------------------------------------------------------
// Command parsing. Each word changes one thing; anything not mentioned keeps
// its current value.

export function parseStormArgs(parts) {
  const out = {};
  const words = parts.map((w) => String(w).toLowerCase()).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const n = Number(w);
    if (Number.isFinite(n)) {
      out.intensity = n;
      continue;
    }
    switch (w) {
      case 'off':
      case 'stop':
        out.off = true;
        break;
      case 'left':
        out.dir = -1;
        break;
      case 'right':
        out.dir = 1;
        break;
      case 'calm':
      case 'still':
        out.dir = 0;
        out.gusty = false;
        break;
      case 'gusty':
      case 'gusts':
        out.gusty = true;
        break;
      case 'steady':
        out.gusty = false;
        break;
      case 'light':
      case 'breeze':
      case 'breezy':
        out.strength = 'light';
        break;
      case 'windy':
      case 'normal':
        out.strength = 'normal';
        break;
      case 'strong':
        out.strength = 'strong';
        break;
      case 'fierce':
      case 'gale':
      case 'howling':
      case 'hurricane':
        out.strength = 'fierce';
        break;
      case 'pile':
      case 'piles':
        if (words[i + 1] === 'off' || words[i + 1] === 'on') {
          out.pile = words[i + 1] === 'on';
          i++;
        }
        break;
      default:
        break;
    }
  }
  return out;
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// How intensity turns into work.

function flakeCountFor(I, area) {
  if (I <= 0.02) return 0;
  const n = 380 * Math.pow(1.85, I - 1) * Math.min(1, I) * area;
  return Math.min(FLAKE_CAP, Math.round(n));
}

function renderScaleFor(I) {
  return I <= 10 ? 1 : 1 + (I - 10) * 0.15;
}

function fluidCellFor(I) {
  if (I <= 5) return 24;
  if (I <= 15) return 24 * Math.pow(4 / 24, (I - 5) / 10);
  return Math.max(1.5, 4 * Math.pow(0.5, (I - 15) / 5));
}

function jacobiItersFor(I) {
  if (I <= 5) return 12;
  if (I <= 10) return Math.round(12 + (I - 5) * 5);
  return Math.round(37 + (I - 10) * 8);
}

// Debris slots are processed every frame whether used or not, so keep the
// pool no bigger than the intensity needs.
function debrisCapFor(I) {
  if (I <= 3) return 16384;
  if (I <= 7) return 32768;
  if (I <= 10) return 65536;
  return 524288;
}

// ---------------------------------------------------------------------------

export function createStormEngine(opts = {}) {
  return new StormEngine(opts);
}

class StormEngine {
  constructor(opts) {
    this.opts = opts;
    this.disposed = false;
    this.onDispose = null;

    this.storm = {
      active: false,
      intensity: DEFAULT_INTENSITY,
      dir: 1,
      strength: 'light',
      gusty: false,
      pile: true,
    };
    this.I = 0;
    this.windBase = 0;
    this.gust = 0;
    this.load = 1; // governor, 0.25..1
    this.slowFrames = 0;
    this.fastFrames = 0;
    this.time = 0;
    this.frameNo = 0;
    this.lastNow = 0;
    this.quietSince = 0;
    this.fps = 60;
    this.flakeActive = 0;
    this.flakeProcessed = 0;
    this.flakeHoldUntil = 0;
    this.splats = [];
    this.blasts = [];
    this.gustJets = [];
    this.nextGustAt = 0;
    this.pendingGusts = [];
    this.mouse = { x: -1, y: -1, px: -1, py: -1, moved: false };

    this.surfaces = new Surfaces();
    this.snowballs = new Snowballs();

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'c-effect__storm-canvas';
    Object.assign(this.canvas.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '1000000',
    });
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('[storm] WebGL2 is not available');
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('[storm] EXT_color_buffer_float is not available');
    }
    this.gl = gl;
    // Chrome falls back to a CPU renderer (SwiftShader) when the GPU is
    // blocklisted. Everything per-particle is ~1000x slower there, so keep
    // the pools tiny for those viewers.
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    this.renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(this.renderer);
    this.maxDim = Math.min(
      8192,
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0]
    );

    this.initGL();
    (opts.parent || document.body).appendChild(this.canvas);

    this.onContextLost = (e) => {
      e.preventDefault();
      console.warn('[storm] WebGL context lost; stopping');
      this.dispose();
    };
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);

    this.onPointerMove = (e) => {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      this.mouse.moved = true;
    };
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });

    const buffer = document.getElementById('messagebuffer');
    if (buffer && window.MutationObserver) {
      this.observer = new MutationObserver((records) => {
        if (!this.storm.active) return;
        for (const r of records) {
          for (const node of r.addedNodes) {
            if (node.nodeType === 1 && this.pendingGusts.length < 6) {
              this.pendingGusts.push(node);
            }
          }
        }
      });
      this.observer.observe(buffer, { childList: true });
    }

    this.tick = (t) => {
      this.raf = 0;
      if (this.disposed) return;
      try {
        this.frame(t / 1000);
      } catch (err) {
        console.error('[storm] frame failed; stopping', err);
        this.dispose();
        return;
      }
      if (!this.disposed && !this.manual) this.raf = requestAnimationFrame(this.tick);
    };
    // Tests can step frames by hand with engine.frame(seconds)
    this.manual = !!(window.StormOptions && window.StormOptions.manual);
    if (!this.manual) this.raf = requestAnimationFrame(this.tick);
  }

  // -------------------------------------------------------------------------
  // Public API

  command(parts) {
    this.setStorm(parseStormArgs(parts));
  }

  setStorm(c) {
    const st = this.storm;
    if (c.off || c.intensity === 0) {
      st.active = false;
      return;
    }
    if (c.intensity !== undefined) {
      st.intensity = Math.min(MAX_INTENSITY, Math.max(0.5, Math.abs(c.intensity)));
    } else if (!st.active) {
      st.intensity = DEFAULT_INTENSITY;
    }
    if (c.dir !== undefined) st.dir = c.dir;
    if (c.strength !== undefined) st.strength = c.strength;
    if (c.gusty !== undefined) st.gusty = c.gusty;
    if (c.pile !== undefined) {
      if (st.pile && !c.pile) this.surfaces.collapseAll(this.time);
      st.pile = c.pile;
    }
    st.active = true;
  }

  throwSnowballs(count, quiet = false) {
    this.snowballs.throwAt(count, this.time, quiet);
  }

  clearSnowballs() {
    // Remove the canvas and impact debris too, unless a storm is using it.
    if (!this.storm.active && !this.I && !this.surfaces.rows.size) {
      this.dispose();
      return;
    }
    this.blasts.length = 0;
    this.snowballs.dispose();
  }

  gustAt(x, y, fx, fy, r = 120) {
    this.splats.push({ x, y, fx, fy, r });
  }

  stats() {
    return {
      fps: Math.round(this.fps),
      intensity: Math.round(this.I * 100) / 100,
      target: this.storm.active ? this.storm.intensity : 0,
      flakes: this.flakeActive,
      flakeCapacity: this.flakes ? this.flakes.cap : 0,
      debrisCapacity: this.debris ? this.debris.cap : 0,
      surfaces: this.surfaces.rows.size,
      canvas: `${this.gl.drawingBufferWidth}x${this.gl.drawingBufferHeight}`,
      fluid: this.vel ? `${this.vel.w}x${this.vel.h}` : '-',
      jacobi: this.jacobi || 0,
      load: Math.round(this.load * 100) / 100,
      software: this.software,
      wind: Math.round(this.windBase),
      gust: Math.round(this.gust * 100) / 100,
      snowballs: this.snowballs.balls.length + this.snowballs.queue.length,
      splats: this.snowballs.splats.length,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener('pointermove', this.onPointerMove);
    if (this.observer) this.observer.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.snowballs.dispose();
    const lose = this.gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    this.canvas.remove();
    if (this.onDispose) this.onDispose(this);
  }

  // -------------------------------------------------------------------------
  // GL setup

  initGL() {
    const gl = this.gl;
    this.P = {
      update: G.program(gl, S.UPDATE_VS, S.NOOP_FS, ['v_p0', 'v_p1']),
      deposit: G.program(gl, S.DEPOSIT_VS, S.DEPOSIT_FS),
      relax: G.program(gl, S.FULLSCREEN_VS, S.RELAX_FS),
      advect: G.program(gl, S.FULLSCREEN_VS, S.FLUID_ADVECT_FS),
      div: G.program(gl, S.FULLSCREEN_VS, S.FLUID_DIV_FS),
      jacobi: G.program(gl, S.FULLSCREEN_VS, S.FLUID_JACOBI_FS),
      subtract: G.program(gl, S.FULLSCREEN_VS, S.FLUID_SUBTRACT_FS),
      rect: G.program(gl, S.RECT_VS, S.RECT_FS),
      cap: G.program(gl, S.CAP_VS, S.CAP_FS),
      particle: G.program(gl, S.PARTICLE_VS, S.PARTICLE_FS),
      ball: G.program(gl, S.BALL_VS, S.BALL_FS),
    };
    this.tf = gl.createTransformFeedback();
    this.emptyVao = gl.createVertexArray();

    this.rowsTex = G.texture(gl, MAX_ROWS, 4, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.atlas = G.doubleTarget(gl, ATLAS_W, MAX_ROWS, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
    G.clearTarget(gl, this.atlas.read);
    G.clearTarget(gl, this.atlas.write);

    this.bandBuf = gl.createBuffer();
    this.bandVao = this.instanceVao(this.bandBuf, [4, 4]);
    this.solidBuf = gl.createBuffer();
    this.solidVao = this.instanceVao(this.solidBuf, [4, 4]);
    this.capBuf = gl.createBuffer();
    this.capVao = this.instanceVao(this.capBuf, [1]);
    this.ballBuf = gl.createBuffer();
    this.ballVao = this.instanceVao(this.ballBuf, [4, 4]);

    this.emitA = new Float32Array(S.MAX_EMIT * 4);
    this.emitB = new Float32Array(S.MAX_EMIT * 4);
    this.splatData = new Float32Array(S.MAX_SPLATS * 4);
    this.splatR = new Float32Array(S.MAX_SPLATS);

    this.flakes = null;
    this.debris = this.makePool(this.debrisCap(0));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  instanceVao(buf, sizes) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    let off = 0;
    sizes.forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, off);
      gl.vertexAttribDivisor(i, 1);
      off += n * 4;
    });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  particleVao(buf, divisor) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STRIDE, 0);
    gl.vertexAttribDivisor(0, divisor);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, 16);
    gl.vertexAttribDivisor(1, divisor);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  makePool(cap, copyFrom = null, copyCount = 0) {
    const gl = this.gl;
    const bufs = [gl.createBuffer(), gl.createBuffer()];
    for (const b of bufs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, cap * STRIDE, gl.DYNAMIC_COPY);
    }
    if (copyFrom && copyCount > 0) {
      gl.bindBuffer(gl.COPY_READ_BUFFER, copyFrom.bufs[copyFrom.cur]);
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, bufs[0]);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, copyCount * STRIDE);
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return {
      cap,
      bufs,
      vaos: bufs.map((b) => ({ update: this.particleVao(b, 0), render: this.particleVao(b, 1) })),
      cur: 0,
    };
  }

  deletePool(pool) {
    if (!pool) return;
    const gl = this.gl;
    for (const v of pool.vaos) {
      gl.deleteVertexArray(v.update);
      gl.deleteVertexArray(v.render);
    }
    for (const b of pool.bufs) gl.deleteBuffer(b);
  }

  ensureFlakeCapacity(n) {
    if (n <= 0) return;
    if (this.flakes && this.flakes.cap >= n) return;
    const cap = Math.min(FLAKE_CAP, Math.max(4096, Math.ceil(n * 1.5)));
    const old = this.flakes;
    this.flakes = this.makePool(cap, old, old ? Math.min(old.cap, this.flakeProcessed) : 0);
    this.deletePool(old);
  }

  debrisCap(I) {
    return this.software ? SOFTWARE_DEBRIS_CAP : debrisCapFor(I);
  }

  ensureDebrisCapacity(n) {
    if (this.debris.cap >= n) return;
    const old = this.debris;
    this.debris = this.makePool(n, old, old.cap);
    this.deletePool(old);
  }

  ensureFluid(gw, gh) {
    if (this.vel && this.vel.w === gw && this.vel.h === gh) return;
    const gl = this.gl;
    G.deleteDoubleTarget(gl, this.vel);
    G.deleteDoubleTarget(gl, this.pres);
    G.deleteTarget(gl, this.divT);
    this.vel = G.doubleTarget(gl, gw, gh, gl.RG16F, gl.RG, gl.HALF_FLOAT, gl.LINEAR);
    this.pres = G.doubleTarget(gl, gw, gh, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
    this.divT = G.target(gl, gw, gh, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
    for (const t of [this.vel.read, this.vel.write, this.pres.read, this.pres.write, this.divT]) {
      G.clearTarget(gl, t);
    }
  }

  ensureIdMap(w, h) {
    if (this.idmap && this.idmap.w === w && this.idmap.h === h) return;
    const gl = this.gl;
    G.deleteTarget(gl, this.idmap);
    this.idmap = G.target(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
  }

  // -------------------------------------------------------------------------
  // Frame

  frame(now) {
    const gl = this.gl;
    const realDt = this.lastNow ? now - this.lastNow : 1 / 60;
    this.lastNow = now;
    const dt = Math.min(Math.max(realDt, 0), 1 / 20);
    this.time += dt;
    this.frameNo++;
    if (realDt > 0) this.fps += (1 / realDt - this.fps) * 0.05;
    this.govern(realDt);

    const viewW = Math.max(1, window.innerWidth);
    const viewH = Math.max(1, window.innerHeight);
    const area = (viewW * viewH) / (1920 * 1080);
    const st = this.storm;
    const t = this.time;

    // Ease toward the requested settings
    const targetI = st.active ? st.intensity : 0;
    this.I += (targetI - this.I) * (1 - Math.exp(-dt / 1.0));
    if (Math.abs(targetI - this.I) < 0.01) this.I = targetI;
    const I = this.I;
    let windTarget = st.dir * WIND_PX_S[st.strength];
    if (st.dir === 0 && st.gusty) {
      windTarget = Math.sin(t * 0.11) * Math.sin(t * 0.037 + 1.3) * WIND_PX_S[st.strength] * 1.4;
    }
    if (!st.active) windTarget = this.windBase;
    this.windBase += (windTarget - this.windBase) * (1 - Math.exp(-dt / 2.0));
    const gustTarget = st.gusty ? (st.strength === 'fierce' ? 1.4 : 1) : 0.12;
    this.gust += (gustTarget - this.gust) * (1 - Math.exp(-dt / 2.0));

    // Scale of the work
    // The governor only trims the heavy end (above 10)
    const loadI = I <= 10 ? I : 10 + (I - 10) * this.load;
    const maxDpr = (window.StormOptions && window.StormOptions.maxDpr) || 2;
    const dpr = Math.min(window.devicePixelRatio || 1, this.software ? 1 : maxDpr);
    const rs = Math.round(renderScaleFor(loadI) * 4) / 4;
    let cw = Math.round(viewW * dpr * rs);
    let ch = Math.round(viewH * dpr * rs);
    const fit = Math.min(1, this.maxDim / cw, this.maxDim / ch, Math.sqrt(48e6 / (cw * ch)));
    cw = Math.max(1, Math.floor(cw * fit));
    ch = Math.max(1, Math.floor(ch * fit));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    let flakeTarget = flakeCountFor(loadI, area);
    if (this.software) flakeTarget = Math.min(flakeTarget, SOFTWARE_FLAKE_CAP);
    this.ensureFlakeCapacity(flakeTarget);
    this.flakeActive = flakeTarget;
    if (flakeTarget >= this.flakeProcessed) {
      this.flakeProcessed = flakeTarget;
      this.flakeHoldUntil = t + 90;
    } else if (t > this.flakeHoldUntil) {
      this.flakeProcessed = flakeTarget;
    }
    this.ensureDebrisCapacity(this.debrisCap(I));

    const cell = fluidCellFor(loadI);
    const gw = Math.max(8, Math.min(2048, Math.round(viewW / cell)));
    const gh = Math.max(8, Math.min(2048, Math.round(viewH / cell)));
    this.ensureFluid(gw, gh);
    this.jacobi = Math.max(6, Math.round(jacobiItersFor(loadI)));
    this.ensureIdMap(Math.ceil(viewW / 2), Math.ceil(viewH / 2));

    // Surfaces
    const piling = st.pile && (st.active || this.surfaces.rows.size > 0);
    this.surfaces.update(t, viewW, viewH, piling);
    this.surfaces.updateSolids(viewW, viewH);
    this.clearAtlasRows();
    gl.bindTexture(gl.TEXTURE_2D, this.rowsTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_ROWS, 4, gl.RGBA, gl.FLOAT, this.surfaces.data);

    this.collectForces(dt, viewW, viewH);
    this.snowballs.update(dt, t, viewW, viewH, (x, y, r) => this.onImpact(x, y, r));
    this.collectEmitters(dt);

    this.drawIdMap(viewW, viewH);
    this.stepFluid(dt, viewW, viewH);
    const collide = st.active && st.pile ? 1 : 0;
    if (this.flakes && this.flakeProcessed > 0) {
      this.updatePool(this.flakes, 0, this.flakeProcessed, dt, viewW, viewH, collide);
    }
    this.updatePool(this.debris, 1, this.debris.cap, dt, viewW, viewH, st.pile ? 1 : 0);
    this.depositAndRelax(dt, st.active, viewW, viewH);
    this.render(viewW, viewH);

    // Shut down once everything has settled
    const busy = st.active || I > 0.02 || this.snowballs.busy;
    if (busy) this.quietSince = t;
    else if (t - this.quietSince > 12) this.dispose();
  }

  // Trim the heavy settings if frames get so slow that a GPU driver reset
  // (Windows resets the GPU after ~2s stuck on one frame) becomes a risk.
  govern(realDt) {
    // Ignore the first second (shader compiles) and background-tab gaps
    if (this.frameNo < 60 || realDt > 2) return;
    if (realDt > 0.3) {
      this.fastFrames = 0;
      if (++this.slowFrames >= 3) {
        this.load = Math.max(0.25, this.load * 0.7);
        this.slowFrames = 0;
      }
    } else if (realDt < 0.1) {
      this.slowFrames = 0;
      if (this.load < 1 && ++this.fastFrames >= 180) {
        this.load = Math.min(1, this.load * 1.15);
        this.fastFrames = 0;
      }
    }
  }

  clearAtlasRows() {
    const rows = this.surfaces.toClear;
    if (!rows.length) return;
    const gl = this.gl;
    gl.enable(gl.SCISSOR_TEST);
    for (const t of [this.atlas.read, this.atlas.write]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.viewport(0, 0, t.w, t.h);
      gl.clearColor(0, 0, 0, 0);
      for (const row of rows) {
        gl.scissor(0, row, ATLAS_W, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    rows.length = 0;
  }

  collectForces(dt, viewW, viewH) {
    this.driveGusts(dt, viewW, viewH);
    const m = this.mouse;
    if (m.moved && m.px >= 0 && dt > 0) {
      const vx = (m.x - m.px) / dt;
      const vy = (m.y - m.py) / dt;
      const sp = Math.hypot(vx, vy);
      if (sp > 30) {
        const k = Math.min(1, 900 / sp) * 0.12;
        this.splats.push({ x: m.x, y: m.y, fx: vx * k, fy: vy * k, r: 70 });
      }
      m.speed = sp;
    } else {
      m.speed = 0;
    }
    m.px = m.x;
    m.py = m.y;
    m.moved = false;

    // New chat messages puff the snow around them
    while (this.pendingGusts.length) {
      const node = this.pendingGusts.shift();
      const r = node.getBoundingClientRect();
      if (r.width <= 0 || r.bottom < 0 || r.top > viewH) continue;
      const dir = Math.random() < 0.5 ? -1 : 1;
      const len = Math.min(1, (node.textContent || '').length / 80);
      this.splats.push({
        x: r.left + r.width * Math.random(),
        y: r.top + r.height * 0.5,
        fx: dir * (120 + 160 * len),
        fy: -40,
        r: 110,
      });
    }
  }

  // Gusts: jets of wind that sweep across the screen downwind. They're
  // pushed into the wind sim as moving splats (the pressure solve would
  // flatten gust fronts baked into the ambient wind). Strong ones scour the
  // tops off the piles as they pass.
  driveGusts(dt, viewW, viewH) {
    const st = this.storm;
    const level = st.active && st.gusty ? this.gust : 0;
    if (level > 0.5 && this.time >= this.nextGustAt && this.gustJets.length < 2) {
      const base = Math.abs(this.windBase);
      const dir = this.windBase < -1 ? -1 : this.windBase > 1 ? 1 : Math.random() < 0.5 ? -1 : 1;
      const r = Math.min(viewW, viewH) * (0.1 + Math.random() * 0.1);
      this.gustJets.push({
        x: dir > 0 ? -r : viewW + r,
        y: viewH * (0.1 + Math.random() * 0.85),
        dir,
        r,
        speed: Math.max(base, 60) * 1.4 + 120,
        extra: (base * 1.2 + 150) * level * (0.7 + Math.random() * 0.6),
        drift: (Math.random() - 0.5) * 80,
      });
      this.nextGustAt = this.time + (1.2 + Math.random() * 2.8) / level;
    }
    for (let i = this.gustJets.length - 1; i >= 0; i--) {
      const g = this.gustJets[i];
      g.x += g.dir * g.speed * dt;
      g.y += g.drift * dt;
      if (g.x < -g.r * 2 || g.x > viewW + g.r * 2) {
        this.gustJets.splice(i, 1);
        continue;
      }
      // Ease in at the edge so it doesn't start as a wall
      const k = g.extra * Math.min(0.04, dt * 0.45);
      this.splats.push({ x: g.x, y: g.y, fx: g.dir * k, fy: -k * 0.08, r: g.r });
    }
  }

  onImpact(x, y, r) {
    this.blasts.push({ x, y, r: r * 1.25, until: this.time + 0.25, burstUntil: this.time + 0.12 });
    this.splats.push({ x, y, fx: 0, fy: -260, r: r * 1.6 });
    this.splats.push({ x: x - r, y, fx: -320, fy: 0, r: r * 1.2 });
    this.splats.push({ x: x + r, y, fx: 320, fy: 0, r: r * 1.2 });
  }

  collectEmitters(dt) {
    const E = [];
    const st = this.storm;
    const s = this.surfaces;
    if (st.active && st.pile && s.listCount > 0) {
      // Spindrift: powder blown off the tops of piles where it's windy
      // Far more of it in a gale, when the gusts are scouring the piles
      const gale = smoothstep(150, 450, Math.abs(this.windBase) * (1 + this.gust));
      E.push({ a: [2, 0, 0, 0], rate: (60 + this.I * 30) * (1 + 8 * gale), speed: 30 + 60 * gale, z: 50, w: 170 });
    }
    for (const rec of s.collapsing) {
      E.push({ a: [0, rec.row, 0, 1], rate: 2500, speed: 25 });
    }
    const m = this.mouse;
    if (m.speed > 150 && s.listCount > 0) {
      const near = s.rowsNear(m.x, m.y, 26, []);
      for (const n of near.slice(0, 6)) {
        E.push({ a: [0, n.row, n.u0, n.u1], rate: Math.min(5000, m.speed * 4), speed: Math.min(260, m.speed * 0.35) });
      }
    }
    for (let i = this.blasts.length - 1; i >= 0; i--) {
      const b = this.blasts[i];
      if (this.time > b.until) {
        this.blasts.splice(i, 1);
        continue;
      }
      for (const n of s.rowsNear(b.x, b.y, b.r, []).slice(0, 8)) {
        E.push({ a: [0, n.row, n.u0, n.u1], rate: 8000, speed: 280 });
      }
      if (this.time < b.burstUntil) {
        E.push({ a: [1, b.x, b.y, b.r * 0.5], rate: 700, speed: 520 });
      }
    }
    const n = Math.min(E.length, S.MAX_EMIT);
    const cap = this.debris.cap;
    for (let i = 0; i < n; i++) {
      const e = E[i];
      const p = Math.min(1, (e.rate * dt * n) / cap);
      this.emitA.set(e.a, i * 4);
      this.emitB.set([p, e.speed || 0, e.z || 0, e.w || 1], i * 4);
    }
    this.emitCount = n;
  }

  drawIdMap(viewW, viewH) {
    const gl = this.gl;
    const s = this.surfaces;
    const t = this.idmap;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.useProgram(this.P.rect);
    gl.uniform2f(this.P.rect.u.u_view, viewW, viewH);
    if (s.bandCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bandBuf);
      gl.bufferData(gl.ARRAY_BUFFER, s.bands.subarray(0, s.bandCount * 8), gl.STREAM_DRAW);
      gl.colorMask(true, false, false, false);
      gl.bindVertexArray(this.bandVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.bandCount);
    }
    if (s.solidCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuf);
      gl.bufferData(gl.ARRAY_BUFFER, s.solids.subarray(0, s.solidCount * 8), gl.STREAM_DRAW);
      gl.colorMask(false, false, false, true);
      gl.bindVertexArray(this.solidVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.solidCount);
    }
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  fullscreen(target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  bindTex(unit, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  stepFluid(dt, viewW, viewH) {
    const gl = this.gl;
    const P = this.P;
    gl.disable(gl.BLEND);

    // Advect + ambient + splats
    const splats = this.splats.splice(0, this.splats.length).slice(-S.MAX_SPLATS);
    this.splatData.fill(0);
    splats.forEach((s, i) => {
      this.splatData.set([s.x, s.y, s.fx, s.fy], i * 4);
      this.splatR[i] = s.r;
    });
    gl.useProgram(P.advect);
    this.bindTex(0, this.vel.read.tex);
    gl.uniform1i(P.advect.u.u_vel, 0);
    gl.uniform2f(P.advect.u.u_grid, this.vel.w, this.vel.h);
    gl.uniform2f(P.advect.u.u_view, viewW, viewH);
    gl.uniform1f(P.advect.u.u_dt, dt);
    gl.uniform1f(P.advect.u.u_time, this.time);
    gl.uniform2f(P.advect.u.u_base, this.windBase, 0);
    gl.uniform1f(P.advect.u.u_gust, this.gust);
    gl.uniform1f(P.advect.u.u_turb, 12 + 1.6 * Math.min(this.I, 15));
    gl.uniform1f(P.advect.u.u_relax, 1 - Math.exp(-dt / 1.2));
    gl.uniform1i(P.advect.u.u_splatCount, splats.length);
    gl.uniform4fv(P.advect.u.u_splats, this.splatData);
    gl.uniform1fv(P.advect.u.u_splatR, this.splatR);
    this.fullscreen(this.vel.write);
    this.vel.swap();

    // Divergence
    gl.useProgram(P.div);
    this.bindTex(0, this.vel.read.tex);
    gl.uniform1i(P.div.u.u_vel, 0);
    this.fullscreen(this.divT);

    // Pressure
    gl.useProgram(P.jacobi);
    gl.uniform1i(P.jacobi.u.u_p, 0);
    gl.uniform1i(P.jacobi.u.u_div, 1);
    this.bindTex(1, this.divT.tex);
    for (let i = 0; i < this.jacobi; i++) {
      this.bindTex(0, this.pres.read.tex);
      this.fullscreen(this.pres.write);
      this.pres.swap();
    }

    // Project
    gl.useProgram(P.subtract);
    this.bindTex(0, this.pres.read.tex);
    this.bindTex(1, this.vel.read.tex);
    gl.uniform1i(P.subtract.u.u_p, 0);
    gl.uniform1i(P.subtract.u.u_vel, 1);
    this.fullscreen(this.vel.write);
    this.vel.swap();
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  updatePool(pool, kind, count, dt, viewW, viewH, pile) {
    const gl = this.gl;
    const P = this.P.update;
    const u = P.u;
    gl.useProgram(P);
    this.bindTex(0, this.vel.read.tex);
    this.bindTex(1, this.idmap.tex);
    this.bindTex(2, this.rowsTex);
    this.bindTex(3, this.atlas.read.tex);
    gl.uniform1i(u.u_wind, 0);
    gl.uniform1i(u.u_idmap, 1);
    gl.uniform1i(u.u_rows, 2);
    gl.uniform1i(u.u_atlas, 3);
    gl.uniform1f(u.u_dt, dt);
    gl.uniform1f(u.u_time, this.time);
    gl.uniform2f(u.u_view, viewW, viewH);
    gl.uniform1i(u.u_kind, kind);
    gl.uniform1i(u.u_active, kind === 0 ? this.flakeActive : 0);
    gl.uniform1ui(u.u_frame, (this.frameNo * 2 + kind) >>> 0);
    gl.uniform1f(u.u_pile, pile);
    gl.uniform1f(u.u_deposit, 0.36);
    gl.uniform1i(u.u_rowListCount, this.surfaces.listCount);
    gl.uniform1i(u.u_emitCount, kind === 1 ? this.emitCount : 0);
    gl.uniform4fv(u.u_emitA, this.emitA);
    gl.uniform4fv(u.u_emitB, this.emitB);

    const src = pool.cur;
    const dst = 1 - src;
    // The output buffer can't be bound anywhere else while feedback writes it
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(pool.vaos[src].update);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, pool.bufs[dst]);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindVertexArray(null);
    pool.cur = dst;
  }

  depositAndRelax(dt, active, viewW, viewH) {
    const gl = this.gl;
    const P = this.P;
    // Unbind the atlas from texture units before rendering into it
    this.bindTex(3, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.atlas.read.fbo);
    gl.viewport(0, 0, ATLAS_W, MAX_ROWS);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(P.deposit);
    gl.uniform2f(P.deposit.u.u_atlasSize, ATLAS_W, MAX_ROWS);
    if (this.flakes && this.flakeProcessed > 0) {
      gl.bindVertexArray(this.flakes.vaos[this.flakes.cur].update);
      gl.drawArrays(gl.POINTS, 0, this.flakeProcessed);
    }
    gl.bindVertexArray(this.debris.vaos[this.debris.cur].update);
    gl.drawArrays(gl.POINTS, 0, this.debris.cap);
    gl.disable(gl.BLEND);

    gl.useProgram(P.relax);
    this.bindTex(2, this.rowsTex);
    this.bindTex(3, this.atlas.read.tex);
    gl.uniform1i(P.relax.u.u_rows, 2);
    gl.uniform1i(P.relax.u.u_atlas, 3);
    gl.uniform1f(P.relax.u.u_k, Math.min(0.25, 0.25 * dt * 60));
    gl.uniform1f(P.relax.u.u_melt, active ? 0 : 4 * dt);
    gl.uniform1f(P.relax.u.u_talus, 0.55);
    this.bindTex(0, this.vel.read.tex);
    gl.uniform1i(P.relax.u.u_wind, 0);
    gl.uniform2f(P.relax.u.u_view, viewW, viewH);
    gl.uniform1f(P.relax.u.u_scour, active && this.storm.pile ? 5 * dt : 0);
    // Only gusts well above the steady wind dig in
    const scourFrom = Math.abs(this.windBase) * 1.25 + 120;
    gl.uniform2f(P.relax.u.u_scourRange, scourFrom, scourFrom + 350);
    this.fullscreen(this.atlas.write);
    this.atlas.swap();
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  render(viewW, viewH) {
    const gl = this.gl;
    const P = this.P;
    const px = gl.drawingBufferWidth / viewW;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const pu = P.particle.u;
    const drawParticles = (pool, kind, count, z0, z1) => {
      if (!pool || count <= 0) return;
      gl.useProgram(P.particle);
      this.bindTex(1, this.idmap.tex);
      gl.uniform1i(pu.u_idmap, 1);
      gl.uniform1i(pu.u_kind, kind);
      gl.uniform2f(pu.u_zr, z0, z1);
      gl.uniform2f(pu.u_view, viewW, viewH);
      gl.uniform1f(pu.u_px, px);
      gl.uniform1f(pu.u_time, this.time);
      gl.bindVertexArray(pool.vaos[pool.cur].render);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };

    // Back to front: far snow, piles, snow at the page's depth, foreground
    drawParticles(this.flakes, 0, this.flakeProcessed, 0, 0.5);

    const s = this.surfaces;
    if (s.capCount) {
      gl.useProgram(P.cap);
      this.bindTex(2, this.rowsTex);
      this.bindTex(3, this.atlas.read.tex);
      gl.uniform1i(P.cap.u.u_rows, 2);
      gl.uniform1i(P.cap.u.u_atlas, 3);
      gl.uniform2f(P.cap.u.u_view, viewW, viewH);
      gl.uniform1f(P.cap.u.u_time, this.time);
      gl.uniform1f(P.cap.u.u_fade, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.capBuf);
      gl.bufferData(gl.ARRAY_BUFFER, s.capRows.subarray(0, s.capCount), gl.STREAM_DRAW);
      gl.bindVertexArray(this.capVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.capCount);
    }

    drawParticles(this.flakes, 0, this.flakeProcessed, 0.5, 0.93);
    drawParticles(this.debris, 1, this.debris.cap, 0, 1);
    drawParticles(this.flakes, 0, this.flakeProcessed, 0.93, 1.01);

    const b = this.snowballs;
    if (b.count) {
      gl.useProgram(P.ball);
      gl.uniform2f(P.ball.u.u_view, viewW, viewH);
      gl.uniform1f(P.ball.u.u_px, px);
      gl.uniform1f(P.ball.u.u_time, this.time);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ballBuf);
      gl.bufferData(gl.ARRAY_BUFFER, b.data.subarray(0, b.count * 8), gl.STREAM_DRAW);
      gl.bindVertexArray(this.ballVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.count);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }
}
