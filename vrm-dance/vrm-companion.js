/**
 * vrm-companion.js
 *
 * A browser "desktop companion" (shimeji / desktop-perch style) for any VRM
 * avatar. It lives in a small transparent canvas that follows the avatar over
 * the page and:
 *   - falls in from the top of the screen and lands on page elements
 *     (their top edges are platforms) or the bottom of the window
 *   - idles (breathing, weight shift, looks at your cursor), walks around,
 *     jumps between elements, sits on element edges swinging her legs,
 *     dozes off if left alone, stretches
 *   - can be dragged (dangles like a pendulum) and thrown
 *   - click = wave, double-click = dance, rub her head = happy
 *   - can play the full VMD dance (or random snippets of it on her own)
 *
 * Clicks only get captured on the avatar's actual pixels (alpha hit-test), so
 * the rest of the page stays usable.
 *
 * Usage:
 *   import { createCompanion } from './vrm-companion.js';
 *   const c = await createCompanion({ vrmUrl, vmdUrl, platforms: '#videowrap, #chatwrap' });
 *   c.dance();      // full dance
 *   c.dispose();    // remove
 */
import * as THREE from 'three';
import { VrmDancer } from './vrm-dance.js';

const GRAVITY = 11; // m/s^2 (avatar is ~1.5 m tall, so this is "real" scale)
const VMD_FPS = 30;

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const qx = (a) => new THREE.Quaternion().setFromAxisAngle(AX, a);
const qy = (a) => new THREE.Quaternion().setFromAxisAngle(AY, a);
const qz = (a) => new THREE.Quaternion().setFromAxisAngle(AZ, a);
const clamp = THREE.MathUtils.clamp;
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const rand = (a, b) => a + Math.random() * (b - a);
const smooth01 = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

const DEFAULT_PLATFORMS = [
  // CyTube layout. #chatline is the chat input bar: she can stand and sit on
  // top of it (it's still keep-clear, so she never stands in front of it).
  '#videowrap', '#chatwrap', '#chatline', '#userlist', '#playlistrow .well', '#pollwrap .well',
  // generic
  '[data-companion-platform]',
].join(', ');

const ZZZ_CSS = `
.c-vrm-companion-zzz { position: fixed; left: 0; top: 0; pointer-events: none; z-index: 10000;
  font: bold 18px/1 sans-serif; color: #fff; text-shadow: 0 0 3px #000, 0 0 6px #000; display: none; }
.c-vrm-companion-zzz span { position: absolute; left: 0; top: 0; opacity: 0;
  animation: c-vrm-companion-z 2.4s linear infinite; }
.c-vrm-companion-zzz span:nth-child(2) { animation-delay: .8s; font-size: 14px; }
.c-vrm-companion-zzz span:nth-child(3) { animation-delay: 1.6s; font-size: 11px; }
@keyframes c-vrm-companion-z {
  0% { transform: translate(0, 0); opacity: 0; }
  15% { opacity: 1; }
  100% { transform: translate(26px, -40px); opacity: 0; }
}`;

// Things she shouldn't stand in front of: the video itself and the chat input.
const DEFAULT_KEEP_CLEAR = '#videowrap .embed-responsive, #ytapiplayer, #chatline';
// Fraction of her height that has to be on screen for a spot to count as good.
const GOOD_VIS = 0.9;

const ACTION_ALIASES = {
  short: 'vibe', snippet: 'vibe', groove: 'vibe',
  nap: 'sleep', zzz: 'sleep', 'wake-up': 'wake', wakeup: 'wake',
  hi: 'wave', hello: 'wave', bye: 'wave',
  throw: 'yeet', fling: 'yeet', toss: 'yeet',
  respawn: 'drop', spawn: 'drop', here: 'drop',
  idle: 'stop', chill: 'stop',
};

export class VrmCompanion extends VrmDancer {
  /** Action names accepted by act(). */
  static ACTIONS = ['dance', 'vibe', 'stop', 'wave', 'sit', 'sleep', 'wake', 'stretch',
    'jump', 'hop', 'walk', 'left', 'right', 'yeet', 'drop'];

  /**
   * @param {object} opts
   * @param {string} opts.vrmUrl
   * @param {string} opts.vmdUrl          dance motion
   * @param {number} [opts.heightPx=240]  on-screen height of the avatar
   * @param {string} [opts.platforms]     CSS selector of elements she can stand on
   * @param {string} [opts.keepClear]     CSS selector of elements she shouldn't stand in front of
   * @param {boolean} [opts.autoDance=true] occasionally dance a snippet unprompted
   * @param {number} [opts.zIndex=9999]
   * @param {(msg:string)=>void} [opts.onStatus]
   */
  constructor(opts) {
    super(Object.assign({
      heightPx: 240,
      platforms: DEFAULT_PLATFORMS,
      keepClear: DEFAULT_KEEP_CLEAR,
      autoDance: true,
      zIndex: 9999,
    }, opts));
    this.travel = 0; // dance in place
    this.mode = 'hidden';
    this.modeTime = 0;
    this.time = 0;
    this.vel = new THREE.Vector2();
    this.cursor = { x: -1e5, y: -1e5, vx: 0, vy: 0, t: 0, inside: false, lastMove: -1e9 };
    this.look = { yaw: 0, pitch: 0 };
    this.face = new Map();
    this.sleepLevel = 0;
    this.petLevel = 0;
    this._misplacedT = 0;
    this._settleUntil = 0;
    this._clearRects = [];
    this.lastInteraction = 0;
    this.hovered = false;
    this._px = new Uint8Array(4);
    this._lastClick = 0;
    this._blinkT = rand(2, 5);
    this._blinkPhase = -1;
  }

  // ---------------------------------------------------------------------------
  // setup
  // ---------------------------------------------------------------------------

  _initRenderer() {
    const canvas = document.createElement('canvas');
    canvas.className = 'c-vrm-companion';
    Object.assign(canvas.style, {
      position: 'fixed', left: '0', top: '0', zIndex: String(this.opts.zIndex),
      pointerEvents: 'none', touchAction: 'none', cursor: 'grab', willChange: 'transform',
    });
    document.body.appendChild(canvas);
    this.canvas = canvas;

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(this.dpr);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 50);
    this.camera.position.set(0, 0, 10);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 1.7));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(0.6, 1.2, 2);
    this.scene.add(sun);

    if (!document.getElementById('c-vrm-companion-style')) {
      const style = document.createElement('style');
      style.id = 'c-vrm-companion-style';
      style.textContent = ZZZ_CSS;
      document.head.appendChild(style);
    }
    this.zzz = document.createElement('div');
    this.zzz.className = 'c-vrm-companion-zzz';
    this.zzz.innerHTML = '<span>Z</span><span>z</span><span>z</span>';
    document.body.appendChild(this.zzz);

    this._onResize = () => {
      this.viewW = window.innerWidth;
      this.viewH = window.innerHeight;
      this._nextScan = 0;
    };
    window.addEventListener('resize', this._onResize);
    this._onResize();
  }

  async load() {
    await super.load();
    this.root.rotation.order = 'ZYX'; // world roll (z) applied after yaw (y)
    this.ppm = this.opts.heightPx / this.rest.height; // CSS px per meter

    // Canvas box around the hips, big enough for dancing arms / dangling legs.
    this.boxW = Math.round(2.4 * this.ppm);
    this.boxH = Math.round(2.7 * this.ppm);
    this.boxHalfW = Math.round(this.boxW / 2);
    this.boxUp = Math.round(1.35 * this.ppm);
    this.renderer.setSize(this.boxW, this.boxH);
    const cam = this.camera;
    cam.left = -this.boxHalfW / this.ppm;
    cam.right = (this.boxW - this.boxHalfW) / this.ppm;
    cam.top = this.boxUp / this.ppm;
    cam.bottom = -(this.boxH - this.boxUp) / this.ppm;
    cam.updateProjectionMatrix();

    this.lookTarget = new THREE.Object3D();
    this.scene.add(this.lookTarget);
    if (this.vrm.lookAt) this.vrm.lookAt.target = this.lookTarget;

    this.exprLookup = new Map();
    for (const n of this.expressionNames) this.exprLookup.set(n.toLowerCase(), n);

    this._bindEvents();
  }

  _bindEvents() {
    const c = this.cursor;
    this._onPointerMove = (e) => {
      const now = performance.now();
      const dt = Math.max(8, now - c.t) / 1000;
      const k = 0.35;
      c.vx = c.vx * (1 - k) + ((e.clientX - c.x) / dt) * k;
      c.vy = c.vy * (1 - k) + ((e.clientY - c.y) / dt) * k;
      if (now - c.t > 200) { c.vx = 0; c.vy = 0; }
      c.x = e.clientX;
      c.y = e.clientY;
      c.t = now;
      c.inside = true;
      c.lastMove = this.time;
      if (this._press && !this._press.dragging) {
        if (Math.hypot(c.x - this._press.x, c.y - this._press.y) > 6) this._startDrag();
      }
    };
    this._onPointerOut = (e) => { if (!e.relatedTarget) c.inside = false; };
    this._onPointerDown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      this._press = { x: e.clientX, y: e.clientY, id: e.pointerId, dragging: false };
    };
    this._onPointerUp = (e) => {
      const press = this._press;
      this._press = null;
      if (!press) return;
      e.preventDefault();
      e.stopPropagation();
      if (press.dragging) this._endDrag();
      else this._onClick();
    };
    window.addEventListener('pointermove', this._onPointerMove, { capture: true, passive: true });
    window.addEventListener('pointerout', this._onPointerOut, { passive: true });
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  dispose() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    window.removeEventListener('pointermove', this._onPointerMove, { capture: true });
    window.removeEventListener('pointerout', this._onPointerOut);
    this.zzz?.remove();
    super.dispose();
  }

  // ---------------------------------------------------------------------------
  // public API
  // ---------------------------------------------------------------------------

  /** Drop in from the top of the screen at a random spot. */
  start() {
    if (!this.loaded) throw new Error('call load() first');
    const W = this.viewW / this.ppm;
    this.root.visible = true;
    this.vel.set(0, 0);
    this.support = null;
    this._scanPlatforms();
    this._updateClearRects();
    // Drop in above a spot where she'll be fully visible and out of the video's way.
    const spot = this._pickSegment(this._allLines().filter((l) => this._visFrac(l) >= GOOD_VIS));
    const x = spot ? rand(spot.x0, spot.x1) : rand(W * 0.2, W * 0.8);
    this.root.position.set(x, this.viewH / this.ppm + 0.4, 0);
    this.root.rotation.set(0, 0, 0);
    this.vrm.humanoid.resetNormalizedPose();
    this._xfade = null;
    this._pending = null;
    this._poseAir(0, 0);
    this.root.updateMatrixWorld(true);
    this.vrm.update(0);
    this.vrm.springBoneManager?.reset();
    this._setMode('fall', 0);
    this._clock.start();
    if (!this._raf) this._tick();
  }

  /** Dance the whole motion (or frames [from, to]). Waits until she's on the ground. */
  dance(from = 0, to = this.vmd.lastFrame) {
    this._queue({ name: 'dance', from, to });
  }

  stopDance() {
    if (this.mode === 'dance') { this._clearMorphs(); this._setMode('idle'); }
  }

  /** Wave at the viewer. */
  wave() {
    this._queue({ name: 'wave' });
  }

  /**
   * Run a named action (see VrmCompanion.ACTIONS). Ground actions wait until
   * she lands; afterwards she goes back to doing her own thing.
   * @returns {boolean} false if the action name is unknown
   */
  act(name) {
    name = String(name || '').toLowerCase();
    name = ACTION_ALIASES[name] || name;
    if (!VrmCompanion.ACTIONS.includes(name)) return false;
    switch (name) {
      case 'drop':
        this.start();
        return true;
      case 'yeet':
        if (this.mode === 'drag' || this.mode === 'hidden') return true;
        if (this.mode === 'dance') this._clearMorphs();
        this._pending = null;
        this.sleepLevel = 0;
        this.support = null;
        {
          // Throw her as high as fits on screen (head stays visible at the top).
          const room = Math.max(1, this.viewH / this.ppm - this.rest.height - this.root.position.y);
          const vy = Math.sqrt(2 * GRAVITY * room * rand(0.75, 1));
          const dir = this.root.position.x < this.viewW / this.ppm / 2 ? 1 : -1;
          this.vel.set(dir * rand(3, 7) * (Math.random() < 0.8 ? 1 : -1), vy);
        }
        this._setMode('fall', 0.15);
        return true;
      case 'stop':
        this._pending = null;
        if (this.mode === 'dance') this._clearMorphs();
        if (this._grounded()) { this.sleepLevel = 0; this._setMode('idle', 0.4); }
        return true;
      default:
        this._queue({ name });
        return true;
    }
  }

  _queue(action) {
    this._pending = action;
    if (this._grounded() && this.mode !== 'jumpPrep') this._runPending();
  }

  _runPending() {
    const a = this._pending;
    this._pending = null;
    if (!a) return;
    if (this.mode === 'dance') this._clearMorphs();
    if (a.name !== 'sleep') this.sleepLevel = 0;
    const line = this.line;
    const x = this.root.position.x;
    switch (a.name) {
      case 'dance':
        this._setMode('dance', 0.5, { frame: a.from ?? 0, end: a.to ?? this.vmd.lastFrame });
        break;
      case 'vibe': {
        const len = Math.round(rand(8, 14) * VMD_FPS);
        const from = Math.round(rand(VMD_FPS * 3, this.vmd.lastFrame - len));
        this._setMode('dance', 0.5, { frame: from, end: from + len });
        break;
      }
      case 'wave':
        this._setMode('wave', 0.25);
        break;
      case 'sit':
        this._setMode('sit', 0.55, { duration: rand(20, 40) });
        break;
      case 'sleep':
        if (this.mode === 'sit') Object.assign(this.modeData, { sleepy: true, duration: Math.max(this.modeData.duration, this.modeTime + 45) });
        else this._setMode('sit', 0.55, { duration: rand(45, 75), sleepy: true });
        break;
      case 'wake':
        if (this.mode === 'sit') {
          this.modeData.sleepy = false;
          this._startle = 1.2;
          this.modeData.duration = this.modeTime + 1.5;
        } else {
          this._setMode('wave', 0.25);
        }
        break;
      case 'stretch':
        this._setMode('stretch', 0.3);
        break;
      case 'jump': {
        const jump = this._findJump();
        if (jump) this._setMode('jumpPrep', 0.25, { vx: jump.vx, vy: jump.vy, faceYaw: Math.sign(jump.dx) * 0.6, ignoreEl: jump.ignoreEl });
        else this._setMode('jumpPrep', 0.25, { vx: 0, vy: Math.sqrt(2 * GRAVITY * 0.5), faceYaw: 0 });
        break;
      }
      case 'hop':
        this._setMode('jumpPrep', 0.25, { vx: 0, vy: Math.sqrt(2 * GRAVITY * 0.5), faceYaw: 0 });
        break;
      case 'left':
      case 'right':
      case 'walk': {
        if (!line) { this._setMode('idle', 0.3); break; }
        const seg = this.seg || line;
        let target;
        if (a.name === 'left') target = seg.x0 + 0.1;
        else if (a.name === 'right') target = seg.x1 - 0.1;
        else {
          target = rand(seg.x0, seg.x1);
          if (Math.abs(target - x) < 0.5) target = clamp(x + (Math.random() < 0.5 ? -1 : 1) * rand(0.6, 1.5), seg.x0, seg.x1);
        }
        if (Math.abs(target - x) < 0.05) this._setMode('idle', 0.3);
        else this._setMode('walk', 0.3, { targetX: target });
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // modes
  // ---------------------------------------------------------------------------

  _grounded() {
    return ['idle', 'walk', 'sit', 'land', 'wave', 'stretch', 'jumpPrep', 'dance'].includes(this.mode);
  }

  _setMode(mode, fade = 0.3, extra = {}) {
    if (fade > 0 && this.mode !== 'hidden') {
      this._xfade = { from: this._snapshotPose(), t: 0, dur: fade };
    } else {
      this._xfade = null;
    }
    this.mode = mode;
    this.modeTime = 0;
    Object.assign(this, { modeData: extra });
    if (mode === 'idle') this.modeData.duration = this.modeData.duration ?? rand(2.5, 6);
  }

  _onClick() {
    const now = this.time;
    const dbl = now - this._lastClick < 0.35;
    this._lastClick = now;
    this.lastInteraction = now;
    if (dbl) {
      if (this.mode === 'dance') { this._clearMorphs(); this._setMode('idle', 0.4); }
      else this.dance();
      return;
    }
    if (this.mode === 'sit' && this.sleepLevel > 0.5) {
      this.sleepLevel = 0;
      this.modeData.sleepy = false;
      this._startle = 1.2;
      this.modeData.duration = Math.max(this.modeTime + 4, this.modeData.duration);
      return;
    }
    if (this.mode === 'sit') {
      this._startle = 0.6;
      return;
    }
    if (['idle', 'walk', 'land', 'stretch'].includes(this.mode)) this._setMode('wave', 0.25);
  }

  _startDrag() {
    this._press.dragging = true;
    this.lastInteraction = this.time;
    this.sleepLevel = 0;
    const p = this._cursorWorld();
    const root = this.root;
    this.drag = {
      offset: new THREE.Vector2(p.x - root.position.x, p.y - root.position.y),
      phi: 0, phiVel: 0,
      prev: p.clone(), prevVel: new THREE.Vector2(), acc: 0,
    };
    // Center of mass (≈ hips) relative to the grab point, to get the pendulum's rest angle.
    const hipsY = this.rest.hipsRoot.y;
    const rx = 0 - this.drag.offset.x, ry = hipsY - this.drag.offset.y;
    this.drag.len = Math.max(0.2, Math.hypot(rx, ry));
    this.drag.phi0 = Math.atan2(rx, -ry);
    this.drag.phi = this.drag.phi0 + root.rotation.z;
    this.support = null;
    this._setMode('drag', 0.2);
  }

  _endDrag() {
    const c = this.cursor;
    const vx = clamp(c.vx / this.ppm, -9, 9);
    const vy = clamp(-c.vy / this.ppm, -9, 9);
    this.vel.set(performance.now() - c.t > 120 ? 0 : vx, performance.now() - c.t > 120 ? 0 : vy);
    this.drag = null;
    this._setMode('fall', 0.2);
  }

  // ---------------------------------------------------------------------------
  // platforms
  // ---------------------------------------------------------------------------

  _scanPlatforms() {
    const out = [];
    let els = [];
    try { els = document.querySelectorAll(this.opts.platforms); } catch (_) { /* bad selector */ }
    for (const el of els) {
      if (this._lineFor(el)) out.push(el);
    }
    this.platformEls = out;
    this._nextScan = this.time + 1;
  }

  /** Top edge of an element (or the window bottom for null) as a walkable line, in meters. */
  _lineFor(el) {
    const ppm = this.ppm;
    if (!el) {
      return { el: null, y: 0, x0: 0.35, x1: this.viewW / ppm - 0.35 };
    }
    if (!el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 140 || r.height < 16) return null;
    // Needs room above to stand, and must be on screen.
    if (r.top < this.opts.heightPx * 0.55 || r.top > this.viewH - 24) return null;
    const margin = 0.22;
    const x0 = Math.max(0.3, r.left / ppm + margin);
    const x1 = Math.min(this.viewW / ppm - 0.3, r.right / ppm - margin);
    if (x1 - x0 < 0.3) return null;
    return { el, y: (this.viewH - r.top) / ppm, x0, x1 };
  }

  /**
   * Every spot she may land on or walk to: each platform's top edge, minus the
   * parts where she'd be standing in front of a keep-clear element (the video).
   */
  _allLines() {
    const lines = [];
    for (const el of [null, ...(this.platformEls || [])]) {
      const l = this._lineFor(el);
      if (l) lines.push(...this._segments(l));
    }
    return lines;
  }

  /** Splits a line around keep-clear rects her body would overlap when standing on it. */
  _segments(line) {
    const ppm = this.ppm;
    const topPx = this.viewH - line.y * ppm;
    const bodyTop = topPx - this.opts.heightPx;
    const half = 0.3; // her half-width, m
    let segs = [[line.x0, line.x1]];
    for (const r of this._clearRects) {
      if (r.bottom <= bodyTop + 8 || r.top >= topPx - 8) continue;
      const a = r.left / ppm - half;
      const b = r.right / ppm + half;
      segs = segs.flatMap(([s, e]) => {
        const out = [];
        if (a > s) out.push([s, Math.min(e, a)]);
        if (b < e) out.push([Math.max(s, b), e]);
        return out;
      }).filter(([s, e]) => e - s >= 0.25);
    }
    return segs.map(([x0, x1]) => ({ el: line.el, y: line.y, x0, x1 }));
  }

  _updateClearRects() {
    this._clearRects = [];
    let els = [];
    try { els = document.querySelectorAll(this.opts.keepClear); } catch (_) { /* bad selector */ }
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width > 40 && r.height > 20 && r.bottom > 0 && r.top < this.viewH) this._clearRects.push(r);
    }
  }

  /** How much of her (0..1) is on screen when standing on this line. */
  _visFrac(line) {
    const H = this.opts.heightPx;
    const topPx = this.viewH - line.y * this.ppm;
    return clamp((Math.min(topPx, this.viewH) - Math.max(topPx - H, 0)) / H, 0, 1);
  }

  /** Random segment, weighted by width (and a little toward lower ones, which are less in the way). */
  _pickSegment(segs) {
    if (!segs.length) return null;
    const w = segs.map((l) => (l.x1 - l.x0) * (l.el ? 1 : 0.8));
    let r = Math.random() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < segs.length; i++) { r -= w[i]; if (r <= 0) return segs[i]; }
    return segs[segs.length - 1];
  }

  /** The good (unobstructed) part of the line she's on that contains x, if any. */
  _segAt(x) {
    if (!this.line) return null;
    return this._segments(this.line).find((sg) => x >= sg.x0 - 0.02 && x <= sg.x1 + 0.02) || null;
  }

  /**
   * True when she's somewhere bad: mostly scrolled off screen, or standing in
   * front of the video. After a moment of that she moves somewhere better.
   */
  _checkPlacement(dt) {
    const calm = ['idle', 'sit', 'stretch'].includes(this.mode);
    if (!calm || !this.line || this._press || this._pending || this.time < this._settleUntil) {
      this._misplacedT = 0;
      return;
    }
    const x = this.root.position.x;
    const bad = this._visFrac(this.line) < GOOD_VIS - 0.05 || !this._segAt(x);
    this._misplacedT = bad ? this._misplacedT + dt : 0;
    if (this._misplacedT > 1.2) {
      this._misplacedT = 0;
      this._relocate();
    }
  }

  _relocate() {
    const x = this.root.position.x;
    this.sleepLevel = 0;
    // Same platform still has a good stretch (just not here): walk over to it.
    if (this._visFrac(this.line) >= GOOD_VIS) {
      const segs = this._segments(this.line);
      if (segs.length) {
        const near = segs.reduce((a, b) => (Math.min(Math.abs(a.x0 - x), Math.abs(a.x1 - x)) <= Math.min(Math.abs(b.x0 - x), Math.abs(b.x1 - x)) ? a : b));
        const tx = clamp(x, near.x0 + 0.15, near.x1 - 0.15);
        this._setMode('walk', 0.3, { targetX: tx });
        return;
      }
    }
    // Otherwise jump to a better platform, or just hop down and fall.
    const jump = this._findJump(true);
    if (jump) {
      this._setMode('jumpPrep', 0.25, { vx: jump.vx, vy: jump.vy, faceYaw: Math.sign(jump.dx) * 0.6, ignoreEl: jump.ignoreEl });
    } else if (!this.line?.el) {
      // Already on the floor and there's nowhere better (e.g. scrolled down so
      // the video and chat fill the window): stay put instead of hopping in
      // place over and over. Look again in a bit, in case the layout changes.
      this._settleUntil = this.time + 8;
    } else {
      const from = this.line?.el;
      this.support = null;
      this.vel.set((Math.random() < 0.5 ? -1 : 1) * 1.2, 2.5);
      this._setMode('fall', 0.2, from ? { ignoreEl: from } : {});
    }
  }

  /** Keeps the avatar attached to its platform (which may move/vanish). Returns false if it fell. */
  _followSupport() {
    const line = this._lineFor(this.support?.el ?? null);
    if (!line || (this.support?.el && !this.support.el.isConnected)) {
      this.support = null;
      this.vel.set(0, 0);
      this._setMode('fall', 0.25);
      return false;
    }
    const root = this.root.position;
    if (this.support && this.support.x0 !== undefined) root.x += line.x0 - this.support.x0;
    root.x = clamp(root.x, line.x0, line.x1);
    root.y = line.y;
    this.support = { el: line.el, x0: line.x0 };
    this.line = line;
    this.seg = this._segAt(root.x);
    return true;
  }

  // ---------------------------------------------------------------------------
  // main loop
  // ---------------------------------------------------------------------------

  _tick = () => {
    this._raf = requestAnimationFrame(this._tick);
    const dt = Math.min(0.05, this._clock.getDelta());
    this.time += dt;
    if (this.time >= this._nextScan) this._scanPlatforms();
    this._updateClearRects();

    this._updateLook(dt);
    this._updateBehavior(dt);
    const r = this.root;
    if (!Number.isFinite(r.rotation.y + r.rotation.z + r.position.x + r.position.y + this.vel.x + this.vel.y + this.look.yaw)) {
      // Safety net: never leave her stuck in a broken pose.
      console.warn('[companion] invalid state, dropping back in', this.mode);
      this.look.yaw = this.look.pitch = 0;
      this.start();
      return;
    }
    if (this._xfade) {
      this._xfade.t += dt;
      const k = smooth01(this._xfade.t / this._xfade.dur);
      this._blendFrom(this._xfade.from, k);
      if (k >= 1) this._xfade = null;
    }
    this._updateFace(dt);

    this.root.updateMatrixWorld(true);
    this.vrm.update(dt);
    this._placeCanvas();
    this.renderer.render(this.scene, this.camera);
    this._hitTest();
  };

  _cursorWorld(out = new THREE.Vector2()) {
    return out.set(this.cursor.x / this.ppm, (this.viewH - this.cursor.y) / this.ppm);
  }

  _updateLook(dt) {
    const head = this._bone('head');
    const hp = head ? head.getWorldPosition(new THREE.Vector3()) : this.root.position;
    const recent = this.cursor.inside && this.time - this.cursor.lastMove < 5;
    let yaw = 0, pitch = 0;
    if (recent) {
      const p = this._cursorWorld();
      const dx = p.x - hp.x, dy = p.y - hp.y;
      yaw = clamp(Math.atan2(dx, 1.6), -0.9, 0.9);
      pitch = clamp(-Math.atan2(dy, 1.6), -0.45, 0.5);
      this.lookTarget.position.set(p.x, p.y, 1.6);
    } else {
      // Idle glances.
      const g = Math.sin(this.time * 0.37) * Math.sin(this.time * 0.23);
      yaw = 0.35 * g;
      pitch = 0.05;
      this.lookTarget.position.set(hp.x + yaw * 2, hp.y - 0.1, hp.z + 3);
    }
    this.look.yaw = damp(this.look.yaw, yaw, 6, dt);
    this.look.pitch = damp(this.look.pitch, pitch, 6, dt);
  }

  _updateBehavior(dt) {
    // May switch mode, so it runs before this frame reads modeData.
    this._checkPlacement(dt);
    this.modeTime += dt;
    const root = this.root;
    const t = this.time;
    const m = this.modeData || {};

    // Head rubbing → happy.
    const c = this.cursor;
    const rubbing = this.hovered && !this._press && Math.hypot(c.vx, c.vy) > 250
      && this.time - c.lastMove < 0.1 && this._cursorOnHead();
    this.petLevel = clamp(this.petLevel + (rubbing ? dt * 1.5 : -dt * 0.6), 0, 1.5);
    if (rubbing) { this.lastInteraction = t; this.sleepLevel = Math.max(0, this.sleepLevel - dt); }
    if (this._startle) this._startle = Math.max(0, this._startle - dt);

    switch (this.mode) {
      case 'fall': {
        this.vel.y = Math.max(-20, this.vel.y - GRAVITY * dt);
        const prevY = root.position.y;
        root.position.x += this.vel.x * dt;
        root.position.y += this.vel.y * dt;
        const maxX = this.viewW / this.ppm - 0.3;
        if (root.position.x < 0.3) { root.position.x = 0.3; this.vel.x = Math.abs(this.vel.x) * 0.4; }
        if (root.position.x > maxX) { root.position.x = maxX; this.vel.x = -Math.abs(this.vel.x) * 0.4; }
        root.rotation.z = damp(root.rotation.z, 0, 5, dt);
        if (m.faceYaw !== undefined) root.rotation.y = damp(root.rotation.y, m.faceYaw, 8, dt);
        else root.rotation.y = damp(root.rotation.y, 0, 3, dt);
        let landing = null;
        if (this.vel.y <= 0) {
          for (const line of this._allLines()) {
            if (m.ignoreEl && line.el === m.ignoreEl) continue;
            if (prevY >= line.y - 1e-3 && root.position.y <= line.y
              && root.position.x >= line.x0 - 0.15 && root.position.x <= line.x1 + 0.15) {
              if (!landing || line.y > landing.y) landing = line;
            }
          }
          if (!landing && root.position.y < 0) landing = this._lineFor(null);
          // Landed on the floor in front of something keep-clear: she relocates once settled.
        }
        this._poseAir(t, this.vel.y);
        if (landing) {
          const impact = -this.vel.y;
          root.position.y = landing.y;
          root.position.x = clamp(root.position.x, landing.x0, landing.x1);
          this.support = { el: landing.el, x0: landing.x0 };
          this.vel.set(0, 0);
          const amount = clamp(impact / 7, 0.25, 1);
          this._setMode('land', 0.12, { amount, duration: 0.25 + 0.45 * amount, impact });
        }
        break;
      }

      case 'drag': {
        const d = this.drag;
        const p = this._cursorWorld();
        const v = new THREE.Vector2().subVectors(p, d.prev).divideScalar(Math.max(dt, 1e-3));
        const ax = clamp((v.x - d.prevVel.x) / Math.max(dt, 1e-3), -60, 60);
        d.acc = d.acc * 0.6 + ax * 0.4;
        d.prev.copy(p);
        d.prevVel.copy(v);
        // Pendulum around the grab point.
        const phiAcc = -(GRAVITY / d.len) * Math.sin(d.phi) - 2.2 * d.phiVel - (d.acc / d.len) * Math.cos(d.phi);
        d.phiVel += phiAcc * dt;
        d.phi = clamp(d.phi + d.phiVel * dt, -1.3, 1.3);
        const theta = d.phi - d.phi0;
        root.rotation.z = theta;
        root.rotation.y = damp(root.rotation.y, 0, 4, dt);
        const cos = Math.cos(theta), sin = Math.sin(theta);
        root.position.x = p.x - (d.offset.x * cos - d.offset.y * sin);
        root.position.y = p.y - (d.offset.x * sin + d.offset.y * cos);
        this._poseDangle(t);
        break;
      }

      case 'land': {
        if (!this._followSupport()) break;
        // Absorb the impact: quick dip that eases back up.
        const u = clamp(this.modeTime / m.duration, 0, 1);
        const dip = Math.min(1, u * 6) * (1 - smooth01(u));
        this._poseStand(t, { crouch: m.amount * 0.9 * dip });
        root.rotation.y = damp(root.rotation.y, 0, 6, dt);
        if (this.modeTime >= m.duration) {
          if (this._pending) this._runPending();
          else this._setMode('idle', 0.3);
        }
        break;
      }

      case 'idle': {
        if (!this._followSupport()) break;
        this._poseStand(t, {});
        root.rotation.y = damp(root.rotation.y, clamp(this.look.yaw * 0.35, -0.35, 0.35), 3, dt);
        if (this.modeTime >= m.duration && !this._press) this._pickNext();
        break;
      }

      case 'walk': {
        if (!this._followSupport()) break;
        const dir = Math.sign(m.targetX - root.position.x) || 1;
        const yawTarget = dir * 1.15;
        root.rotation.y = damp(root.rotation.y, yawTarget, 8, dt);
        const turned = Math.abs(root.rotation.y - yawTarget) < 0.3;
        const speed = turned ? 0.85 : 0.2;
        const step = Math.min(speed * dt, Math.abs(m.targetX - root.position.x));
        root.position.x += dir * step;
        this.support.x0 = this.line.x0;
        this.walkPhase = (this.walkPhase || 0) + (Math.max(step, dt * 0.2) / 0.5) * Math.PI;
        this._applyWalk(this.walkPhase, 1);
        this._addHeadLook(0.5);
        if (Math.abs(m.targetX - root.position.x) < 0.01 || this.modeTime > 12) {
          if (m.thenJump) this._setMode('jumpPrep', 0.25, m.thenJump);
          else this._setMode('idle', 0.35);
        }
        break;
      }

      case 'jumpPrep': {
        if (!this._followSupport()) break;
        const T = 0.32;
        root.rotation.y = damp(root.rotation.y, m.faceYaw ?? 0, 10, dt);
        this._poseStand(t, { crouch: 0.8 * smooth01(this.modeTime / T), armsBack: smooth01(this.modeTime / T) });
        if (this.modeTime >= T) {
          this.vel.set(m.vx, m.vy);
          this.support = null;
          this._setMode('fall', 0.15, { faceYaw: m.faceYaw, ignoreEl: m.ignoreEl });
        }
        break;
      }

      case 'sit': {
        if (!this._followSupport()) break;
        root.rotation.y = damp(root.rotation.y, 0, 5, dt);
        const alone = t - this.lastInteraction > 6;
        if (m.sleepy && t - this.lastInteraction > 1.5) this.sleepLevel = Math.min(1, this.sleepLevel + dt / 2.5);
        else if (this.modeTime > 10 && alone) this.sleepLevel = Math.min(1, this.sleepLevel + dt / 4);
        else if (!alone) this.sleepLevel = Math.max(0, this.sleepLevel - dt);
        this._poseSit(t, this.sleepLevel);
        if (this.modeTime > m.duration && (this.sleepLevel < 0.5 || this.modeTime > m.duration + 25)) {
          this.sleepLevel = 0;
          this._setMode('idle', 0.6);
        }
        break;
      }

      case 'wave': {
        if (!this._followSupport()) break;
        root.rotation.y = damp(root.rotation.y, clamp(this.look.yaw * 0.5, -0.4, 0.4), 6, dt);
        this._poseStand(t, {});
        const k = Math.min(smooth01(this.modeTime / 0.3), smooth01((1.9 - this.modeTime) / 0.3));
        this._set('rightUpperArm', qy(0.35 * k).multiply(qz(THREE.MathUtils.lerp(1.26, -1.0, k))));
        this._set('rightLowerArm', qz(-k * (1.1 + 0.45 * Math.sin(this.modeTime * 11))).multiply(qy(0.3 * (1 - k))));
        this._set('rightHand', qz(-0.2 * k));
        this._set('head', qy(this.look.yaw * 0.6).multiply(qx(this.look.pitch * 0.6)).multiply(qz(0.12 * k)));
        if (this.modeTime >= 1.9) this._setMode('idle', 0.3);
        break;
      }

      case 'stretch': {
        if (!this._followSupport()) break;
        const D = 2.6;
        const k = Math.min(smooth01(this.modeTime / 0.7), smooth01((D - this.modeTime) / 0.6));
        this._poseStand(t, {});
        const up = THREE.MathUtils.lerp(-1.26, 1.4, k);
        this._set('leftUpperArm', qz(up));
        this._set('rightUpperArm', qz(-up));
        this._set('leftLowerArm', qy(-0.3 * (1 - k)).multiply(qz(0.3 * k)));
        this._set('rightLowerArm', qy(0.3 * (1 - k)).multiply(qz(-0.3 * k)));
        this._set('spine', qx(-0.15 * k));
        this._set('head', qx(-0.25 * k));
        this.modeData.k = k;
        if (this.modeTime >= D) this._setMode('idle', 0.3);
        break;
      }

      case 'dance': {
        if (!this._followSupport()) break;
        root.rotation.y = damp(root.rotation.y, 0, 8, dt);
        m.frame += dt * VMD_FPS * this.speed;
        this._applyDance(Math.min(m.frame, m.end));
        if (m.frame >= m.end + VMD_FPS * 0.3) {
          this._clearMorphs();
          this._setMode('idle', 0.6);
        }
        break;
      }
    }
  }

  _cursorOnHead() {
    const head = this._bone('head');
    if (!head) return false;
    const hp = head.getWorldPosition(new THREE.Vector3());
    const p = this._cursorWorld();
    return Math.abs(p.x - hp.x) < 0.22 && p.y > hp.y - 0.05 && p.y < hp.y + 0.35;
  }

  _pickNext() {
    const line = this.line;
    const onElement = !!line?.el;
    const options = [];
    const width = this.seg ? this.seg.x1 - this.seg.x0 : 0;
    if (width > 0.8) options.push(['walk', 3]);
    const jump = this._findJump();
    if (jump) options.push(['jump', 2.2]);
    if (onElement) options.push(['sit', 2]);
    options.push(['stretch', 0.5]);
    options.push(['idle', 1]);
    if (this.opts.autoDance) options.push(['snippet', 0.35]);
    const total = options.reduce((s, o) => s + o[1], 0);
    let r = Math.random() * total;
    let pick = 'idle';
    for (const [name, w] of options) { r -= w; if (r <= 0) { pick = name; break; } }

    const x = this.root.position.x;
    switch (pick) {
      case 'walk': {
        const seg = this.seg || line;
        let target = rand(seg.x0, seg.x1);
        if (Math.abs(target - x) < 0.5) target = clamp(x + (Math.random() < 0.5 ? -1 : 1) * rand(0.6, 1.5), seg.x0, seg.x1);
        this._setMode('walk', 0.3, { targetX: target });
        break;
      }
      case 'jump': {
        // Walk closer first if the jump is long.
        const faceYaw = Math.sign(jump.dx) * 0.6;
        this._setMode('jumpPrep', 0.25, { vx: jump.vx, vy: jump.vy, faceYaw, ignoreEl: jump.ignoreEl });
        break;
      }
      case 'sit':
        this.sleepLevel = 0;
        this._setMode('sit', 0.55, { duration: rand(12, 30) });
        break;
      case 'stretch':
        this._setMode('stretch', 0.3);
        break;
      case 'snippet': {
        const len = Math.round(rand(8, 14) * VMD_FPS);
        const from = Math.round(rand(VMD_FPS * 3, this.vmd.lastFrame - len));
        this._setMode('dance', 0.5, { frame: from, end: from + len });
        break;
      }
      default:
        this._setMode('idle', 0.3);
    }
  }

  /** Picks a reachable landing spot on another platform; returns launch velocity. */
  _findJump(relocating = false) {
    const here = this.root.position;
    const maxUp = Math.min(3.2, this.viewH / this.ppm * 0.6);
    const maxDx = relocating ? 8 : 5;
    const candidates = [];
    for (const line of this._allLines()) {
      // Not the stretch she's already on, and only spots where she's fully visible.
      if (this.line && line.el === this.line.el && here.x >= line.x0 - 0.05 && here.x <= line.x1 + 0.05) continue;
      if (this._visFrac(line) < GOOD_VIS) continue;
      const tx = clamp(here.x + rand(-2.5, 2.5), line.x0 + 0.15, Math.max(line.x0 + 0.15, line.x1 - 0.15));
      const dx = tx - here.x, dy = line.y - here.y;
      if (dy > maxUp || Math.abs(dx) > maxDx) continue;
      if (Math.abs(dx) < 0.3 && Math.abs(dy) < 0.3) continue;
      candidates.push({ line, tx, dx, dy, w: 1 / (1 + Math.hypot(dx, dy)) });
    }
    if (!candidates.length) return null;
    let r = Math.random() * candidates.reduce((s, c) => s + c.w, 0);
    let c = candidates[0];
    for (const cand of candidates) { r -= cand.w; if (r <= 0) { c = cand; break; } }
    const h = Math.max(0, c.dy) + 0.45;
    const vy = Math.sqrt(2 * GRAVITY * h);
    const tFlight = (vy + Math.sqrt(Math.max(0, vy * vy - 2 * GRAVITY * c.dy))) / GRAVITY;
    // Jumping down off a box: drop through the box she's leaving instead of landing back on it.
    const ignoreEl = c.dy < -0.2 && this.line && c.line.el !== this.line.el ? this.line.el : undefined;
    return { vx: c.dx / tFlight, vy, dx: c.dx, ignoreEl };
  }

  // ---------------------------------------------------------------------------
  // procedural poses (rotations in the avatar's +Z-facing frame)
  // ---------------------------------------------------------------------------

  _set(bone, q) {
    const node = this._bone(bone);
    if (node) node.quaternion.copy(this._toVrmQ(q));
  }

  _hipsOffset(x, y, z) {
    const hips = this._bone('hips');
    hips.position.copy(this.rest.hipsLocal).add(this._toVrmV(new THREE.Vector3(x, y, z)));
  }

  _addHeadLook(amount) {
    const yaw = (this.look.yaw - this.root.rotation.y * 0.5) * amount;
    this._set('neck', qy(yaw * 0.4).multiply(qx(this.look.pitch * 0.4 * amount)));
    this._set('head', qy(yaw * 0.6).multiply(qx(this.look.pitch * 0.6 * amount)));
  }

  _poseStand(t, { crouch = 0, armsBack = 0 } = {}) {
    this.vrm.humanoid.resetNormalizedPose();
    const breath = Math.sin(t * 1.7);
    const sway = Math.sin(t * 0.6);
    const pet = clamp(this.petLevel, 0, 1);
    const hipsQ = qz(0.035 * sway).multiply(qx(0.35 * crouch));
    this._set('hips', hipsQ);
    this._set('spine', qx(0.012 * breath + 0.2 * crouch).multiply(qz(-0.04 * sway)));
    this._set('chest', qx(0.012 * breath));
    const yaw = this.look.yaw - this.root.rotation.y;
    this._set('neck', qy(yaw * 0.4).multiply(qx(this.look.pitch * 0.4)));
    this._set('head', qy(yaw * 0.6).multiply(qx(this.look.pitch * 0.6 - 0.1 * pet))
      .multiply(qz(0.04 * Math.sin(t * 0.45) + 0.18 * pet)));
    const down = 1.26 - 0.02 * breath;
    this._set('leftUpperArm', qx(0.6 * armsBack).multiply(qz(-down)));
    this._set('rightUpperArm', qx(0.6 * armsBack).multiply(qz(down)));
    this._set('leftLowerArm', qy(-0.3));
    this._set('rightLowerArm', qy(0.3));
    this._set('leftHand', qz(-0.15));
    this._set('rightHand', qz(0.15));
    this._hipsOffset(0.025 * sway, -0.17 * crouch - 0.004 * (1 + breath), 0);
    this._plantFeet(hipsQ);
  }

  _plantFeet(hipsQ) {
    for (const [side, out] of [['left', 1], ['right', -1]]) {
      const r = this.rest[side];
      const target = r.footRoot.clone();
      target.x += out * 0.02;
      const restToe = r.toesRoot.clone().sub(r.footRoot);
      this._solveLeg(side, target, qy(out * 0.12), null, restToe, hipsQ);
    }
  }

  _poseSit(t, sleepy) {
    this.vrm.humanoid.resetNormalizedPose();
    const s = sleepy;
    const awake = 1 - s;
    const breath = Math.sin(t * (1.7 - 0.7 * s));
    const pet = clamp(this.petLevel, 0, 1);
    this._set('hips', qx(-0.06 * awake + 0.08 * s));
    this._set('spine', qx(0.015 * breath + 0.12 * s));
    this._set('chest', qx(0.015 * breath + 0.05 * s));
    const yaw = this.look.yaw * awake;
    this._set('neck', qy(yaw * 0.4).multiply(qx(this.look.pitch * 0.4 * awake + 0.15 * s)));
    this._set('head', qy(yaw * 0.6).multiply(qx(this.look.pitch * 0.6 * awake + 0.35 * s - 0.1 * pet))
      .multiply(qz(0.18 * s + 0.15 * pet + 0.05 * Math.sin(t * 0.5) * awake)));
    // Legs dangling over the edge, kicking a little when awake.
    const kick = awake * 0.3;
    for (const [side, sgn, ph] of [['left', 1, 0], ['right', -1, 2.2]]) {
      this._set(`${side}UpperLeg`, qy(sgn * 0.1).multiply(qx(-1.42)));
      this._set(`${side}LowerLeg`, qx(1.35 - kick * (0.5 + 0.5 * Math.sin(t * 2.6 + ph))));
      this._set(`${side}Foot`, qx(0.35));
    }
    // Hands on the edge beside the thighs (or in the lap when dozing).
    const fwd = -0.25 - 0.35 * s;
    this._set('leftUpperArm', qx(fwd).multiply(qz(-1.2)));
    this._set('rightUpperArm', qx(fwd).multiply(qz(1.2)));
    this._set('leftLowerArm', qy(-0.35 - 0.4 * s));
    this._set('rightLowerArm', qy(0.35 + 0.4 * s));
    this._set('leftHand', qz(0.35));
    this._set('rightHand', qz(-0.35));
    const seat = 0.07 - this.rest.left.upperRoot.y; // thighs resting on the edge
    this._hipsOffset(0, seat, -0.04);
  }

  _poseAir(t, vy) {
    this.vrm.humanoid.resetNormalizedPose();
    const flail = Math.sin(t * 13);
    const up = clamp(-vy / 6, 0, 1);
    this._set('leftUpperArm', qx(-0.25).multiply(qz(-0.5 + 0.9 * up + 0.3 * flail * up)));
    this._set('rightUpperArm', qx(-0.25).multiply(qz(0.5 - 0.9 * up + 0.3 * flail * up)));
    this._set('leftLowerArm', qy(-0.5));
    this._set('rightLowerArm', qy(0.5));
    const tuck = 1 - up * 0.5;
    this._set('leftUpperLeg', qx(-0.45 * tuck + 0.25 * flail * up));
    this._set('rightUpperLeg', qx(-0.2 * tuck - 0.25 * flail * up));
    this._set('leftLowerLeg', qx(0.9 * tuck + 0.2));
    this._set('rightLowerLeg', qx(0.5 * tuck + 0.2));
    this._set('leftFoot', qx(0.45));
    this._set('rightFoot', qx(0.45));
    this._set('spine', qx(-0.08 + 0.1 * (1 - up)));
    this._addHeadLook(0.6);
  }

  _poseDangle(t) {
    this.vrm.humanoid.resetNormalizedPose();
    const w = Math.sin(t * 7), w2 = Math.sin(t * 5.3 + 1);
    this._set('leftUpperArm', qx(-0.3).multiply(qz(-0.85 + 0.15 * w2)));
    this._set('rightUpperArm', qx(-0.3).multiply(qz(0.85 - 0.15 * w2)));
    this._set('leftLowerArm', qy(-0.6 - 0.2 * w));
    this._set('rightLowerArm', qy(0.6 + 0.2 * w));
    this._set('leftUpperLeg', qx(-0.2 + 0.35 * w));
    this._set('rightUpperLeg', qx(-0.2 - 0.35 * w));
    this._set('leftLowerLeg', qx(0.5 + 0.3 * Math.max(0, w)));
    this._set('rightLowerLeg', qx(0.5 + 0.3 * Math.max(0, -w)));
    this._set('leftFoot', qx(0.5));
    this._set('rightFoot', qx(0.5));
    this._set('spine', qx(0.05));
    this._addHeadLook(0.7);
  }

  // ---------------------------------------------------------------------------
  // face
  // ---------------------------------------------------------------------------

  _expr(name) {
    return this.exprLookup.get(name.toLowerCase());
  }

  _updateFace(dt) {
    const em = this.vrm.expressionManager;
    if (!em) return;
    if (this.mode === 'dance') return; // the VMD drives the face

    const target = new Map();
    const add = (name, v) => {
      const real = this._expr(name);
      if (real) target.set(real, Math.max(target.get(real) || 0, v));
    };
    const m = this.modeData || {};
    switch (this.mode) {
      case 'wave': add('happy', 1); add('aa', 0.3); break;
      case 'drag': add(this.modeTime < 1.5 ? 'surprised' : 'sad', 0.75); add('oh', 0.3); break;
      case 'fall': add('surprised', 0.6); break;
      case 'land': if (m.impact > 6) add('surprised', 0.5); break;
      case 'sit': add('relaxed', 0.35 * (1 - this.sleepLevel)); add('blink', this.sleepLevel); break;
      case 'stretch': add('blink', m.k || 0); add('oh', 0.6 * (m.k || 0)); break;
      default: add('happy', 0.12);
    }
    if (this.petLevel > 0.4) add('happy', 1);
    if (this._startle) add('surprised', clamp(this._startle * 1.5, 0, 0.8));

    // Auto blink, unless the eyes are already closed/smiling.
    const blinkName = this._expr('blink');
    const eyesBusy = (target.get(blinkName) || 0) > 0.3 || (target.get(this._expr('happy')) || 0) > 0.5;
    this._blinkT -= dt;
    if (this._blinkT <= 0 && this._blinkPhase < 0) { this._blinkPhase = 0; this._blinkT = rand(2, 6); }
    if (this._blinkPhase >= 0) {
      this._blinkPhase += dt / 0.16;
      const b = Math.sin(Math.min(1, this._blinkPhase) * Math.PI);
      if (!eyesBusy && blinkName) target.set(blinkName, Math.max(target.get(blinkName) || 0, b));
      if (this._blinkPhase >= 1) this._blinkPhase = -1;
    }

    for (const name of this.expressionNames) {
      const cur = this.face.get(name) || 0;
      const isBlink = name === blinkName && this._blinkPhase >= 0;
      const next = isBlink ? (target.get(name) || 0) : damp(cur, target.get(name) || 0, 10, dt);
      this.face.set(name, next);
      em.setValue(name, next);
    }
  }

  // ---------------------------------------------------------------------------
  // canvas placement + hit testing
  // ---------------------------------------------------------------------------

  _placeCanvas() {
    const hips = this._bone('hips').getWorldPosition(new THREE.Vector3());
    const ax = Math.round(hips.x * this.ppm);
    const ay = Math.round(this.viewH - hips.y * this.ppm);
    const left = ax - this.boxHalfW;
    const top = ay - this.boxUp;
    this.canvas.style.transform = `translate(${left}px, ${top}px)`;
    this.camera.position.set(ax / this.ppm, (this.viewH - ay) / this.ppm, 10);
    this.canvasRect = { left, top };

    // Zzz bubble next to the head while dozing.
    const show = this.mode === 'sit' && this.sleepLevel > 0.6;
    this.zzz.style.display = show ? 'block' : 'none';
    if (show) {
      const head = this._bone('head').getWorldPosition(new THREE.Vector3());
      this.zzz.style.transform = `translate(${Math.round(head.x * this.ppm + 0.12 * this.ppm)}px, ${Math.round(this.viewH - head.y * this.ppm - 0.2 * this.ppm)}px)`;
    }
  }

  /** Reads the alpha under the cursor right after rendering; only then do we take pointer events. */
  _hitTest() {
    const c = this.cursor;
    const r = this.canvasRect;
    let hit = false;
    if (c.inside && r && c.x >= r.left && c.x < r.left + this.boxW && c.y >= r.top && c.y < r.top + this.boxH) {
      const gl = this.renderer.getContext();
      const px = Math.floor((c.x - r.left) * this.dpr);
      const py = Math.floor((r.top + this.boxH - c.y) * this.dpr);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this._px);
      hit = this._px[3] > 24;
    }
    const dragging = !!this._press;
    this.hovered = hit;
    const pe = hit || dragging ? 'auto' : 'none';
    if (this.canvas.style.pointerEvents !== pe) this.canvas.style.pointerEvents = pe;
    const cur = dragging ? 'grabbing' : 'grab';
    if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur;
  }
}

/** Loads and starts a companion. Resolves once she's on screen. */
export async function createCompanion(opts) {
  const companion = new VrmCompanion(opts);
  try {
    await companion.load();
    companion.start();
    return companion;
  } catch (error) {
    companion.dispose();
    throw error;
  }
}

export { VrmDancer };
