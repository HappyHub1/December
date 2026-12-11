// Small WebGL2 helpers for the storm engine.

export function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    const numbered = src
      .split('\n')
      .map((l, i) => `${String(i + 1).padStart(3)}: ${l}`)
      .join('\n');
    throw new Error(`[storm] shader compile failed:\n${log}\n${numbered}`);
  }
  return sh;
}

// Builds a program and caches its uniform locations on `prog.u`.
// `feedback` is a list of transform feedback varyings (interleaved).
export function program(gl, vsSrc, fsSrc, feedback = null) {
  const prog = gl.createProgram();
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  if (feedback) {
    gl.transformFeedbackVaryings(prog, feedback, gl.INTERLEAVED_ATTRIBS);
  }
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`[storm] program link failed: ${gl.getProgramInfoLog(prog)}`);
  }
  const u = {};
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog, i);
    const name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(prog, info.name);
  }
  prog.u = u;
  return prog;
}

export function texture(gl, w, h, internal, format, type, filter = gl.NEAREST) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  tex.w = w;
  tex.h = h;
  tex.format = format;
  tex.type = type;
  return tex;
}

// A texture + framebuffer pair to render into.
export function target(gl, w, h, internal, format, type, filter) {
  const tex = texture(gl, w, h, internal, format, type, filter);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`[storm] framebuffer incomplete (${status.toString(16)})`);
  }
  return { tex, fbo, w, h };
}

export function deleteTarget(gl, t) {
  if (!t) return;
  gl.deleteTexture(t.tex);
  gl.deleteFramebuffer(t.fbo);
}

// Ping-pong pair of render targets.
export function doubleTarget(gl, w, h, internal, format, type, filter) {
  const a = target(gl, w, h, internal, format, type, filter);
  const b = target(gl, w, h, internal, format, type, filter);
  return {
    read: a,
    write: b,
    w,
    h,
    swap() {
      const t = this.read;
      this.read = this.write;
      this.write = t;
    },
  };
}

export function deleteDoubleTarget(gl, d) {
  if (!d) return;
  deleteTarget(gl, d.read);
  deleteTarget(gl, d.write);
}

export function clearTarget(gl, t, r = 0, g = 0, b = 0, a = 0) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
  gl.viewport(0, 0, t.w, t.h);
  gl.clearColor(r, g, b, a);
  gl.clear(gl.COLOR_BUFFER_BIT);
}
