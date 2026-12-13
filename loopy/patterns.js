import { program } from '../storm/gl.js';

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float time, amount, tunnel, seed;
uniform vec3 cursor;
uniform vec4 waves[4];
out vec4 frag;
const float PI = 3.14159265;

mat2 spin(float a) {
  return mat2(cos(a), sin(a), -sin(a), cos(a));
}
vec3 dye(float x) {
  return .53 + .47 * cos(6.28318 * (x + vec3(.0, .31, .62)));
}

void main() {
  float unit = min(size.x, size.y);
  vec2 uv = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size;
  vec2 p = (uv - .5) * size / unit;
  float t = time * .36 + seed;
  float r = length(p);
  vec2 d = p - cursor.xy;
  p += (spin(.65) * d) * (.5 * cursor.z / (1. + dot(d,d) * 40.));
  float echo = 0.;
  for (int i=0; i<4; i++) {
    vec2 v = p - waves[i].xy;
    float band = (length(v) - waves[i].z) * 26.;
    echo += waves[i].w * exp(-abs(band)) * (.62 + .38 * cos(5. * band));
  }

  // Fold space around a changing number of petals. Invert and repeat each
  // petal to reveal finer, self-similar filaments inside its outline.
  float angle = atan(p.y, p.x) + .33 * t + .48 * sin(4.2 * r - t);
  float wedge = PI / (5. + mod(floor(seed * 5.), 5.));
  float a = abs(mod(angle + wedge, 2. * wedge) - wedge);
  vec2 q = vec2(cos(a), sin(a)) * (r + .025 * sin(10. * r - t));
  q = q * (2.8 + .34 * sin(t)) - vec2(.88, .18);
  vec3 light = vec3(0.);
  float hue = seed + .08 * t + .38 * r;
  for (int j=0; j<4; j++) {
    q = abs(q) / clamp(dot(q,q), .17, 1.6) - vec2(1.13, .72 + .18 * cos(t));
    q = spin(.42 + .2 * sin(t * .62)) * q;
    float f = float(j);
    float line = length(q) - (.76 + .22 * sin(t + f + 5. * r));
    float width = max(.009, fwidth(line) * .72);
    float ink = .012 / (width + abs(line)) + .16 * exp(-abs(line) * 6.);
    light += dye(hue + .157 * f + .09 * length(q)) * ink / (1. + .29 * f);
  }
  float iris = sin(30. * log(r + .16) + 2.2 * t + 2. * cos(a * PI / wedge));
  light += dye(hue + .2) * pow(.5 + .5 * iris, 12.) * .35 * tunnel;
  float edge = smoothstep(.11, .76, r);
  float reach = mix(edge, 1., smoothstep(.2, .86, amount));
  vec3 color = light * amount * reach + echo * dye(hue + .8) * .8;
  // Premultiplied, soft highlights. Keep the underlying scene visible.
  color = .84 * (1. - exp(-color * 1.7));
  frag = vec4(color, max(color.r, max(color.g, color.b)));
}`;

export function createPatterns(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const software = info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const budget = software ? 210000 : 940000;
  const shader = program(gl, VERTEX, FRAGMENT);
  gl.useProgram(shader);
  const u = shader.u;
  const rings = new Float32Array(16);
  return {
    software,
    draw({ w, h, time, trip, tunnel, seed, waves, pointer, quality }) {
      const pixels = budget * (software ? Math.max(.65, quality) : quality);
      const scale = Math.min(1, Math.sqrt(pixels / (w * h)));
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
        gl.uniform2f(u.size, width, height);
      }
      const unit = Math.min(w, h);
      const x = px => (px - w / 2) / unit;
      const y = py => (py - h / 2) / unit;
      rings.fill(0);
      waves.forEach((wave, i) => {
        rings.set([x(wave.x), y(wave.y), wave.radius / unit, wave.life], i * 4);
      });
      gl.uniform4fv(u.waves, rings);
      gl.uniform3f(u.cursor, x(pointer.x), y(pointer.y), pointer.weight);
      gl.uniform1f(u.seed, seed);
      gl.uniform1f(u.time, time);
      gl.uniform1f(u.amount, trip);
      gl.uniform1f(u.tunnel, tunnel);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteProgram(shader);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
