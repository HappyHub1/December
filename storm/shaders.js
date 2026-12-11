// GLSL for the storm engine.
//
// Coordinate conventions (everything except the final on-screen passes):
//   * Simulation space is CSS pixels, origin top-left, +y down.
//   * Off-screen textures (wind, id map) map texel row 0 to the top of the
//     screen, so `texture(tex, cssPos / u_view)` just works.
//   * Only the passes that draw to the canvas flip y into clip space.

export const MAX_EMIT = 32;
export const MAX_SPLATS = 16;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const COMMON = `
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float rnd(uint a) { return float(pcg(a)) * (1.0 / 4294967296.0); }
float rnd2(uint a, uint b) { return rnd(a * 1597334677u ^ pcg(b + 0x9e3779b9u)); }

float hash21(vec2 p) {
  uvec2 q = uvec2(ivec2(floor(p)) + ivec2(1 << 20));
  return rnd(q.x * 1973u ^ pcg(q.y * 9277u + 26699u));
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.7);
    a *= 0.5;
  }
  return s;
}

// Everything about a flake that doesn't change while it falls comes from its
// index: how deep it is (z), its parallax scale (s), size and fall speed.
//   z < 0.50  far      tiny, faint, slow
//   z < 0.93  plane    the DOM's depth; these land on things
//   else      near     big, out of focus, fast
void flakeProps(uint id, out float z, out float s, out float size, out float fall) {
  z = rnd2(id, 11u);
  float bs = rnd2(id, 12u);
  s = z < 0.93 ? mix(0.38, 1.0, z / 0.93) : mix(1.5, 3.0, (z - 0.93) / 0.07);
  size = mix(2.0, 5.0, bs * bs) * s;
  fall = mix(24.0, 52.0, rnd2(id, 13u)) * pow(s, 0.9);
}
`;

// ---------------------------------------------------------------------------
// Particle update (transform feedback). One shader handles both pools:
//   u_kind 0: flakes. p1 = (age, alive, evt, evtData)
//   u_kind 1: debris. p1 = (age, kind, evt, evtData)
//             kind 0 = free slot, [1,2) = powder carrying (kind - 1) px of
//             snow, 2 = chunk from a snowball.
// evt != 0 means "this frame, add evt px of snow at atlas texel evtData"
// (row * 4096 + column). The deposit pass turns those into pile height.

export const UPDATE_VS = HEADER + `
layout(location = 0) in vec4 a_p0;
layout(location = 1) in vec4 a_p1;
out vec4 v_p0;
out vec4 v_p1;

uniform float u_dt;
uniform float u_time;
uniform vec2 u_view;
uniform int u_kind;
uniform int u_active;
uniform uint u_frame;
uniform sampler2D u_wind;
uniform sampler2D u_idmap;
uniform sampler2D u_rows;
uniform sampler2D u_atlas;
uniform float u_pile;
uniform float u_deposit;
uniform int u_rowListCount;
uniform int u_emitCount;
uniform vec4 u_emitA[${MAX_EMIT}];
uniform vec4 u_emitB[${MAX_EMIT}];
` + COMMON + `
vec2 windAt(vec2 p) {
  return texture(u_wind, clamp(p / u_view, 0.0, 1.0)).xy;
}

bool inView(vec2 p) {
  return p.x > 0.0 && p.y > 0.0 && p.x < u_view.x && p.y < u_view.y;
}

// Did p just hit the snow on top of a surface? If so, which atlas texel.
// id >= 0 is a flake: the page isn't a single flat plane, so each flake
// only lands on some surfaces (decided per flake and surface, so it's
// consistent frame to frame). Otherwise the top box would shelter
// everything under it.
bool hitPile(vec2 p, float prevY, int id, out float evtData) {
  evtData = 0.0;
  vec4 idv = texture(u_idmap, p / u_view);
  int row = int(idv.r * 255.0 + 0.5) - 1;
  if (row < 0) return false;
  if (id >= 0 && rnd2(uint(id) * 7919u + uint(row), 23u) > 0.3) return false;
  vec4 R0 = texelFetch(u_rows, ivec2(row, 0), 0);
  vec4 R1 = texelFetch(u_rows, ivec2(row, 1), 0);
  if (R1.z < 0.5) return false;
  float u = clamp((p.x - R0.x) / R0.z, 0.0, 1.0);
  int tx = int(u * (R1.x - 1.0) + 0.5);
  float h = texelFetch(u_atlas, ivec2(tx, row), 0).r;
  // Crossed the top of the snow this frame
  float surf = R0.y - h - 0.5;
  if (p.y >= surf && prevY < surf && p.y <= R0.y + 12.0) {
    evtData = float(row) * 4096.0 + float(tx);
    return true;
  }
  return false;
}

void flake(uint id) {
  vec2 pos = a_p0.xy;
  vec2 vel = a_p0.zw;
  float age = a_p1.x;
  float alive = a_p1.y;
  float evt = 0.0;
  float evtData = 0.0;

  float z, s, size, fall;
  flakeProps(id, z, s, size, fall);
  bool want = int(id) < u_active;
  uint seed = pcg(id ^ (u_frame * 2654435761u));
  float m = 60.0 + size * 2.0;

  if (alive < 0.5) {
    if (want) {
      // Joining mid-storm: appear anywhere and fade in, so the snow
      // thickens instead of arriving as a wall from the top.
      pos = vec2(rnd2(seed, 1u) * (u_view.x + 2.0 * m) - m,
                 rnd2(seed, 2u) * (u_view.y + 40.0) - 40.0);
      vel = vec2(0.0, fall);
      age = 0.0;
      alive = 1.0;
    }
  } else {
    age += u_dt;
    float ph = rnd2(id, 14u) * 6.2831;
    float fr = mix(0.18, 0.7, rnd2(id, 15u));
    float amp = mix(5.0, 18.0, rnd2(id, 16u)) * s;
    float t = u_time;
    vec2 flutter = vec2(sin(t * fr * 6.2831 + ph) + 0.5 * sin(t * fr * 15.1 + ph * 3.1),
                        0.4 * cos(t * fr * 9.3 + ph * 1.7)) * amp;
    vec2 target = vec2(0.0, fall) + windAt(pos) * pow(s, 0.85) + flutter;
    vel = mix(vel, target, 1.0 - exp(-u_dt * 3.0));
    float prevY = pos.y;
    pos += vel * u_dt;

    if (pos.x < -m) pos.x += u_view.x + 2.0 * m;
    else if (pos.x > u_view.x + m) pos.x -= u_view.x + 2.0 * m;

    bool landed = false;
    if (u_pile > 0.5 && z >= 0.5 && z < 0.93 && inView(pos)) {
      if (hitPile(pos, prevY, int(id), evtData)) {
        evt = u_deposit * size * size;
        // Only some flakes visibly stop; the rest keep falling so stacked
        // surfaces (chat lines) below still get snow.
        landed = rnd2(seed, 24u) < 0.4;
      }
    }

    if (landed || pos.y > u_view.y + size * 3.0 + 10.0 || pos.y < -260.0) {
      if (want) {
        pos = vec2(rnd2(seed, 3u) * (u_view.x + 2.0 * m) - m,
                   -size * 3.0 - rnd2(seed, 4u) * 30.0);
        vel = vec2(0.0, fall);
        age = 10.0;
      } else {
        alive = 0.0;
        pos = vec2(-1000.0);
      }
    }
  }
  v_p0 = vec4(pos, vel);
  v_p1 = vec4(age, alive, evt, evtData);
}

void debris(uint id) {
  vec2 pos = a_p0.xy;
  vec2 vel = a_p0.zw;
  float age = a_p1.x;
  float kind = a_p1.y;
  float evt = 0.0;
  float evtData = 0.0;
  uint seed = pcg(id * 3u ^ (u_frame * 2246822519u));

  if (kind < 0.5) {
    // Free slot: maybe get picked up by one of this frame's emitters.
    if (u_emitCount > 0) {
      int e = min(int(rnd2(seed, 1u) * float(u_emitCount)), u_emitCount - 1);
      vec4 A = u_emitA[e];
      vec4 B = u_emitB[e];
      int type = int(A.x + 0.5);
      if (type == 2) {
        // Spindrift: any surface, but only where the wind is strong
        if (u_rowListCount > 0) {
          int li = min(int(rnd2(seed, 2u) * float(u_rowListCount)), u_rowListCount - 1);
          A = vec4(3.0, texelFetch(u_rows, ivec2(li, 3), 0).x, 0.0, 1.0);
          type = 3;
        } else {
          type = -1;
        }
      }
      if (type >= 0 && rnd2(seed, 3u) < B.x) {
        if (type == 0 || type == 3) {
          int row = int(A.y + 0.5);
          vec4 R0 = texelFetch(u_rows, ivec2(row, 0), 0);
          vec4 R1 = texelFetch(u_rows, ivec2(row, 1), 0);
          vec4 R2 = texelFetch(u_rows, ivec2(row, 2), 0);
          float u = mix(A.z, A.w, rnd2(seed, 4u));
          int tx = int(u * (R1.x - 1.0) + 0.5);
          float h = texelFetch(u_atlas, ivec2(tx, row), 0).r;
          vec2 sp = vec2(R0.x + u * R0.z, R0.y - h * rnd2(seed, 5u));
          vec2 w = windAt(sp);
          bool ok = R1.y > 0.5 && h > 0.25 && sp.x >= R2.x && sp.x <= R2.z;
          if (type == 3) {
            ok = ok && rnd2(seed, 6u) < smoothstep(B.z, B.w, length(w));
          }
          if (ok) {
            float amt = min(h, mix(0.2, 0.55, rnd2(seed, 7u)) * (type == 3 ? 0.6 : 1.0));
            evt = -amt;
            evtData = float(row) * 4096.0 + float(tx);
            pos = vec2(sp.x, max(sp.y, R2.y));
            float a = rnd2(seed, 8u) * 6.2831;
            vel = w * 0.7 + vec2(cos(a), -abs(sin(a))) * B.y * mix(0.3, 1.0, rnd2(seed, 9u));
            age = 0.0;
            kind = 1.0 + amt;
          }
        } else if (type == 1) {
          // Burst of chunks around a point (snowball impact)
          float a = rnd2(seed, 4u) * 6.2831;
          vec2 dir = vec2(cos(a), sin(a));
          pos = A.yz + dir * sqrt(rnd2(seed, 5u)) * A.w;
          vel = normalize(dir + vec2(0.0, -0.45)) * B.y * mix(0.25, 1.0, rnd2(seed, 6u));
          age = 0.0;
          kind = 2.0;
        }
      }
    }
  } else {
    age += u_dt;
    vec2 w = windAt(pos);
    if (kind < 2.0) {
      // Powder rides the wind and settles slowly
      vec2 target = w * 1.1 + vec2(0.0, 38.0);
      vel = mix(vel, target, 1.0 - exp(-u_dt * 1.6));
      vel.y += 30.0 * u_dt;
    } else {
      vel.y += 900.0 * u_dt;
      vel = mix(vel, w, 1.0 - exp(-u_dt * 0.25));
    }
    float prevY = pos.y;
    pos += vel * u_dt;

    bool dead = pos.y > u_view.y + 20.0 || pos.x < -80.0 || pos.x > u_view.x + 80.0 ||
                age > (kind < 2.0 ? 14.0 : 3.0);
    if (!dead && kind < 2.0 && age > 0.3 && vel.y > 0.0 && u_pile > 0.5 && inView(pos) &&
        (length(w) < 240.0 || age > 4.0)) {
      if (hitPile(pos, prevY, -1, evtData)) {
        evt = kind - 1.0;
        dead = true;
      }
    }
    if (dead) {
      kind = 0.0;
      pos = vec2(-1000.0);
    }
  }
  v_p0 = vec4(pos, vel);
  v_p1 = vec4(age, kind, evt, evtData);
}

void main() {
  if (u_kind == 0) flake(uint(gl_VertexID));
  else debris(uint(gl_VertexID));
}
`;

export const NOOP_FS = HEADER + `
out vec4 o;
void main() { o = vec4(0.0); }
`;

// ---------------------------------------------------------------------------
// Deposit: every particle with an event this frame becomes a 1px point in
// the pile atlas, added (or subtracted) with additive blending.

export const DEPOSIT_VS = HEADER + `
layout(location = 1) in vec4 a_p1;
uniform vec2 u_atlasSize;
out float v_amt;
void main() {
  gl_PointSize = 1.0;
  v_amt = a_p1.z;
  if (a_p1.z == 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float row = floor(a_p1.w / 4096.0);
  float tx = a_p1.w - row * 4096.0;
  vec2 ndc = ((vec2(tx, row) + 0.5) / u_atlasSize) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

export const DEPOSIT_FS = HEADER + `
in float v_amt;
out vec4 o;
void main() { o = vec4(v_amt, 0.0, 0.0, 0.0); }
`;

// ---------------------------------------------------------------------------
// Fullscreen triangle for grid passes.

export const FULLSCREEN_VS = HEADER + `
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Pile relaxation: snow slumps to a natural slope, smooths out single-flake
// spikes, spills off the ends and melts when asked.
export const RELAX_FS = HEADER + `
uniform sampler2D u_atlas;
uniform sampler2D u_rows;
uniform float u_k;
uniform float u_melt;
uniform float u_talus;
uniform sampler2D u_wind;
uniform vec2 u_view;
uniform float u_scour;
uniform vec2 u_scourRange;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 R0 = texelFetch(u_rows, ivec2(c.y, 0), 0);
  vec4 R1 = texelFetch(u_rows, ivec2(c.y, 1), 0);
  int n = int(R1.x);
  if (R1.y < 0.5 || c.x >= n) {
    o = vec4(0.0);
    return;
  }
  float h = texelFetch(u_atlas, c, 0).r;
  bool hasL = c.x > 0;
  bool hasR = c.x < n - 1;
  float l = hasL ? texelFetch(u_atlas, c - ivec2(1, 0), 0).r : -1.5;
  float r = hasR ? texelFetch(u_atlas, c + ivec2(1, 0), 0).r : -1.5;
  float sp = R0.z / max(float(n), 1.0);
  float tal = u_talus * sp;
  float flow = 0.0;
  flow += max(0.0, l - h - tal) - max(0.0, h - l - tal);
  flow += max(0.0, r - h - tal) - max(0.0, h - r - tal);
  float ls = hasL ? l : h;
  float rs = hasR ? r : h;
  float nh = h + flow * u_k + (ls + rs - 2.0 * h) * u_k * 0.2 - u_melt;
  // Strong gusts scour the top layer off (spindrift shows it blowing away).
  // Peaks stick up into the wind and go first.
  if (u_scour > 0.0 && h > 0.0) {
    vec2 sp2 = vec2(R0.x + (float(c.x) + 0.5) * sp, R0.y - h - 2.0);
    float w = length(texture(u_wind, clamp(sp2 / u_view, 0.0, 1.0)).xy);
    float exposed = 1.0 + clamp(h - 0.5 * (ls + rs), 0.0, 1.5);
    nh -= u_scour * smoothstep(u_scourRange.x, u_scourRange.y, w) * exposed;
  }
  o = vec4(clamp(nh, 0.0, R0.w), 0.0, 0.0, 0.0);
}
`;

// ---------------------------------------------------------------------------
// Wind: a small incompressible fluid sim. Each step advects the velocity,
// relaxes it toward the ambient wind (base + traveling gusts + curl-noise
// eddies) and adds splats from the mouse, chat and snowballs.

export const FLUID_ADVECT_FS = HEADER + `
uniform sampler2D u_vel;
uniform vec2 u_grid;
uniform vec2 u_view;
uniform float u_dt;
uniform float u_time;
uniform vec2 u_base;
uniform float u_gust;
uniform float u_turb;
uniform float u_relax;
uniform int u_splatCount;
uniform vec4 u_splats[${MAX_SPLATS}];
uniform float u_splatR[${MAX_SPLATS}];
out vec4 o;
` + COMMON + `
float psi(vec2 p, float t) {
  return fbm(p / 260.0 + vec2(t * 0.05, t * 0.031)) ;
}
vec2 ambient(vec2 p) {
  float t = u_time;
  vec2 dir = length(u_base) > 1.0 ? normalize(u_base) : vec2(1.0, 0.0);
  vec2 perp = vec2(-dir.y, dir.x);
  // Gusts. Speed changes along the wind would be flattened by the pressure
  // solve, so gusts vary across it instead: lanes of faster wind that wander,
  // plus surges of the whole field. (Traveling gusts come in as splats.)
  float lane = vnoise(vec2(dot(p, perp) / 420.0, t * 0.35));
  float surge = vnoise(vec2(t * 0.4, 7.3));
  float g = clamp(lane * 0.6 + surge * 0.6 - 0.2, 0.0, 1.0);
  float gustMul = max(0.45, 1.0 + u_gust * ((lane - 0.5) * 1.6 + (surge - 0.35) * 1.0));
  // Eddies drift with the base wind
  vec2 q = p - u_base * t * 0.6;
  float e = 6.0;
  float dx = psi(q + vec2(e, 0.0), t) - psi(q - vec2(e, 0.0), t);
  float dy = psi(q + vec2(0.0, e), t) - psi(q - vec2(0.0, e), t);
  vec2 curl = vec2(dy, -dx) / (2.0 * e) * 260.0;
  return u_base * gustMul + curl * u_turb * (1.0 + u_gust * g * 1.5);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_grid;
  vec2 p = uv * u_view;
  vec2 v = texture(u_vel, uv).xy;
  vec2 back = (p - v * u_dt) / u_view;
  vec2 va = texture(u_vel, back).xy;
  va = mix(va, ambient(p), u_relax);
  for (int i = 0; i < ${MAX_SPLATS}; i++) {
    if (i >= u_splatCount) break;
    vec4 s = u_splats[i];
    vec2 d = p - s.xy;
    float r = u_splatR[i];
    va += s.zw * exp(-dot(d, d) / (r * r));
  }
  o = vec4(va, 0.0, 1.0);
}
`;

export const FLUID_DIV_FS = HEADER + `
uniform sampler2D u_vel;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 m = textureSize(u_vel, 0) - 1;
  float L = texelFetch(u_vel, clamp(c - ivec2(1, 0), ivec2(0), m), 0).x;
  float R = texelFetch(u_vel, clamp(c + ivec2(1, 0), ivec2(0), m), 0).x;
  float B = texelFetch(u_vel, clamp(c - ivec2(0, 1), ivec2(0), m), 0).y;
  float T = texelFetch(u_vel, clamp(c + ivec2(0, 1), ivec2(0), m), 0).y;
  o = vec4(0.5 * ((R - L) + (T - B)), 0.0, 0.0, 1.0);
}
`;

export const FLUID_JACOBI_FS = HEADER + `
uniform sampler2D u_p;
uniform sampler2D u_div;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 m = textureSize(u_p, 0) - 1;
  float L = texelFetch(u_p, clamp(c - ivec2(1, 0), ivec2(0), m), 0).x;
  float R = texelFetch(u_p, clamp(c + ivec2(1, 0), ivec2(0), m), 0).x;
  float B = texelFetch(u_p, clamp(c - ivec2(0, 1), ivec2(0), m), 0).x;
  float T = texelFetch(u_p, clamp(c + ivec2(0, 1), ivec2(0), m), 0).x;
  float d = texelFetch(u_div, c, 0).x;
  o = vec4((L + R + B + T - d) * 0.25, 0.0, 0.0, 1.0);
}
`;

export const FLUID_SUBTRACT_FS = HEADER + `
uniform sampler2D u_p;
uniform sampler2D u_vel;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 m = textureSize(u_p, 0) - 1;
  float L = texelFetch(u_p, clamp(c - ivec2(1, 0), ivec2(0), m), 0).x;
  float R = texelFetch(u_p, clamp(c + ivec2(1, 0), ivec2(0), m), 0).x;
  float B = texelFetch(u_p, clamp(c - ivec2(0, 1), ivec2(0), m), 0).x;
  float T = texelFetch(u_p, clamp(c + ivec2(0, 1), ivec2(0), m), 0).x;
  vec2 v = texelFetch(u_vel, c, 0).xy - 0.5 * vec2(R - L, T - B);
  o = vec4(v, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Id map: surface bands (R = row + 1) and solid occluders (A) as rects.

export const RECT_VS = HEADER + `
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_val;
uniform vec2 u_view;
out vec4 v_val;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 p = mix(a_rect.xy, a_rect.zw, c);
  gl_Position = vec4(p / u_view * 2.0 - 1.0, 0.0, 1.0);
  v_val = a_val;
}
`;

export const RECT_FS = HEADER + `
in vec4 v_val;
out vec4 o;
void main() { o = v_val; }
`;

// ---------------------------------------------------------------------------
// Snow caps sitting on top of page elements.

export const CAP_VS = HEADER + `
layout(location = 0) in float a_row;
uniform sampler2D u_rows;
uniform vec2 u_view;
out vec2 v_p;
flat out int v_row;
void main() {
  int row = int(a_row + 0.5);
  v_row = row;
  vec4 R0 = texelFetch(u_rows, ivec2(row, 0), 0);
  vec4 R2 = texelFetch(u_rows, ivec2(row, 2), 0);
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 lo = vec2(R0.x - 2.0, R0.y - R0.w * 1.3 - 4.0);
  vec2 hi = vec2(R0.x + R0.z + 2.0, R0.y + 6.0);
  lo = max(lo, vec2(R2.x, R2.y - R0.w * 1.3 - 4.0));
  hi = min(hi, R2.zw);
  if (hi.x <= lo.x || hi.y <= lo.y) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 p = mix(lo, hi, c);
  v_p = p;
  vec2 ndc = p / u_view * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
`;

export const CAP_FS = HEADER + `
in vec2 v_p;
flat in int v_row;
uniform sampler2D u_rows;
uniform sampler2D u_atlas;
uniform float u_time;
uniform float u_fade;
out vec4 o;
` + COMMON + `
vec4 R0;
int n;
float heightAt(float x) {
  float u = clamp((x - R0.x) / R0.z, 0.0, 1.0) * float(n - 1);
  int i = int(floor(u));
  float f = fract(u);
  float a = texelFetch(u_atlas, ivec2(i, v_row), 0).r;
  float b = texelFetch(u_atlas, ivec2(min(i + 1, n - 1), v_row), 0).r;
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}
void main() {
  R0 = texelFetch(u_rows, ivec2(v_row, 0), 0);
  vec4 R1 = texelFetch(u_rows, ivec2(v_row, 1), 0);
  n = int(R1.x);
  float x = v_p.x;
  float hl = heightAt(x - 2.5);
  float hr = heightAt(x + 2.5);
  float h = (heightAt(x) * 2.0 + hl + hr) * 0.25;
  // Round off the ends of the cap like a cornice
  float de = min(x - R0.x, R0.x + R0.z - x);
  h *= sqrt(clamp((de + 1.0) / 7.0, 0.0, 1.0));
  float rowf = float(v_row) * 7.13 + R1.w;
  // Lumpy, powdery silhouette
  float lump = (vnoise(vec2(x * 0.16, rowf)) - 0.5) * 0.9 +
               (vnoise(vec2(x * 0.85, rowf + 3.0)) - 0.5) * 0.55;
  float hs = h + lump * min(h, 3.0);
  float d = R0.y - v_p.y;

  float a = smoothstep(hs + 0.7, hs - 0.6, d) *
            smoothstep(-1.7, -0.7, d) *
            smoothstep(0.12, 0.9, h);
  float t = clamp(d / max(hs, 0.5), 0.0, 1.0);
  float slope = (hr - hl) / 5.0;
  float light = 0.84 + 0.16 * t + clamp(slope * 0.5, -0.1, 0.1);
  vec3 col = mix(vec3(0.72, 0.79, 0.92), vec3(1.0), pow(t, 0.55)) * light;
  col *= 0.93 + 0.07 * hash21(floor(v_p * 1.5));
  col *= mix(0.84, 1.0, smoothstep(-1.0, 1.0, d));
  // Glints
  float gh = hash21(floor(v_p * 0.5) + vec2(rowf * 13.0, 0.0));
  if (gh > 0.982) {
    float tw = pow(0.5 + 0.5 * sin(u_time * (1.5 + gh * 5.0) + gh * 91.0), 18.0);
    col += tw * 0.9 * smoothstep(0.2, 0.6, t);
  }
  a *= 0.9 + 0.1 * vnoise(v_p * 0.7);

  // Soft shadow the snow casts onto the element under it
  float sh = smoothstep(-5.0, -1.0, d) * (1.0 - smoothstep(-1.0, 0.2, d)) *
             smoothstep(0.2, 2.0, h) * 0.26;
  vec4 snow = vec4(col * a, a);
  vec4 shadow = vec4(vec3(0.02, 0.03, 0.08) * sh, sh);
  o = (snow + shadow * (1.0 - snow.a)) * u_fade;
  if (o.a < 0.002) discard;
}
`;

// ---------------------------------------------------------------------------
// Flakes and debris, drawn as instanced quads. Fast particles are stretched
// along their velocity into soft streaks (motion blur).

export const PARTICLE_VS = HEADER + `
layout(location = 0) in vec4 a_p0;
layout(location = 1) in vec4 a_p1;
uniform int u_kind;
uniform vec2 u_zr;
uniform vec2 u_view;
uniform float u_px;
uniform float u_time;
uniform sampler2D u_idmap;
out vec2 v_local;
flat out float v_r;
flat out float v_L;
flat out float v_a;
flat out float v_type;
flat out float v_rot;
flat out float v_seed;
` + COMMON + `
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  uint id = uint(gl_InstanceID);
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  float alive = a_p1.y;
  if (alive < 0.5) return;
  float size, alpha, type;
  if (u_kind == 0) {
    float z, s, fall;
    flakeProps(id, z, s, size, fall);
    if (z < u_zr.x || z >= u_zr.y) return;
    if (z < 0.5) {
      alpha = mix(0.45, 0.75, z / 0.5);
      type = 0.0;
      // Far snow falls behind the video
      alpha *= 1.0 - texture(u_idmap, clamp(a_p0.xy / u_view, 0.0, 1.0)).a;
    } else if (z < 0.93) {
      alpha = 0.92;
      type = 1.0;
    } else {
      // Only some of the closest flakes are drawn; a screen full of big
      // blurry ones looks like dirt on the lens
      if (rnd2(id, 18u) > 0.55) return;
      alpha = mix(0.5, 0.26, (z - 0.93) / 0.07);
      type = 2.0;
    }
    alpha *= smoothstep(0.0, 1.0 + rnd2(id, 17u) * 1.5, a_p1.x);
  } else {
    if (alive < 2.0) {
      size = 1.3 + (alive - 1.0) * 3.0;
      alpha = 0.85;
      type = 3.0;
    } else {
      size = mix(4.0, 11.0, rnd2(id, 21u));
      alpha = 0.95;
      type = 4.0;
    }
    alpha *= 1.0 - smoothstep(10.0, 14.0, a_p1.x);
  }
  if (alpha < 0.003) return;

  float r = size * 0.5;
  // Keep sub-pixel flakes from shimmering: grow them to ~0.6 device px and
  // dim them to keep the same brightness.
  float minR = 0.6 / u_px;
  if (r < minR) {
    alpha *= (r * r) / (minR * minR);
    r = minR;
  }
  vec2 vel = a_p0.zw;
  float sp = length(vel);
  vec2 ax = sp > 1.0 ? vel / sp : vec2(0.0, 1.0);
  // Chunks are heavy and slow to blur; flakes streak in strong wind
  float L = type > 3.5 ? min(sp * 0.004, r * 1.2)
          : type > 1.5 && type < 2.5 ? min(sp * 0.01, r * 2.0)
          : min(sp * 0.018, r * 6.0);
  alpha *= r / (r + L * 0.6);
  vec2 perp = vec2(-ax.y, ax.x);
  float pad = r + 1.5 / u_px;
  vec2 local = corner * vec2(L + pad, pad);
  vec2 p = a_p0.xy + ax * local.x + perp * local.y;

  v_local = local;
  v_r = r;
  v_L = L;
  v_a = alpha;
  v_type = type;
  v_seed = rnd2(id, 19u);
  v_rot = v_seed * 6.2831 + u_time * mix(-1.2, 1.2, rnd2(id, 20u));
  vec2 ndc = p / u_view * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
`;

export const PARTICLE_FS = HEADER + `
in vec2 v_local;
flat in float v_r;
flat in float v_L;
flat in float v_a;
flat in float v_type;
flat in float v_rot;
flat in float v_seed;
uniform float u_px;
out vec4 o;
` + COMMON + `
void main() {
  vec2 q = vec2(max(abs(v_local.x) - v_L, 0.0), v_local.y);
  float d = length(q);
  float rn = d / v_r;
  float aa = 1.0 / (v_r * u_px);
  float a;
  vec3 col = vec3(0.96, 0.975, 1.0);
  if (v_type < 0.5 || v_type > 2.5 && v_type < 3.5) {
    a = mix(exp(-rn * rn * 2.5), smoothstep(1.0, 0.4, rn), 0.5);
  } else if (v_type < 1.5) {
    // Soft core, plus a six-armed crystal when it's big enough to see
    a = mix(exp(-rn * rn * 2.5), smoothstep(1.0, 0.45, rn), 0.55);
    float crystal = smoothstep(3.0, 6.0, v_r * u_px) * (1.0 - smoothstep(0.5, 2.0, v_L));
    if (crystal > 0.0) {
      float c = cos(v_rot), s = sin(v_rot);
      vec2 k = mat2(c, -s, s, c) * v_local / v_r;
      float ang = atan(k.y, k.x);
      float rr = length(k);
      float arms = pow(abs(cos(3.0 * ang)), 12.0);
      float twigs = pow(abs(cos(9.0 * ang)), 8.0) * step(0.45, rr) * 0.25;
      float shape = 0.3 + 0.7 * arms + twigs;
      float star = smoothstep(shape + aa, shape - aa * 2.0, rr) * 0.9 + exp(-rr * rr * 18.0) * 0.4;
      a = mix(a, clamp(star, 0.0, 1.0), crystal);
    }
  } else if (v_type < 2.5) {
    // Out-of-focus foreground flake: a soft glow with no hard edge
    a = exp(-rn * rn * 3.2) * (1.0 - smoothstep(0.75, 1.0, rn));
    col = vec3(0.98, 0.99, 1.0);
  } else {
    // Snowball chunk: lumpy and lit from the upper left
    float ang = atan(v_local.y, v_local.x);
    float lump = 1.0 + 0.18 * (vnoise(vec2(cos(ang), sin(ang)) * 2.0 + v_seed * 40.0) - 0.5);
    float rr = rn / lump;
    a = smoothstep(1.0, 1.0 - aa * 2.0, rr);
    vec2 nq = v_local / (v_r * lump);
    vec3 nrm = vec3(nq, sqrt(max(0.0, 1.0 - dot(nq, nq))));
    float diff = max(dot(nrm, normalize(vec3(-0.5, -0.6, 0.7))), 0.0);
    col = mix(vec3(0.66, 0.73, 0.86), vec3(1.0), 0.25 + 0.75 * diff);
  }
  a *= v_a;
  if (a < 0.002) discard;
  o = vec4(col * a, a);
}
`;

// ---------------------------------------------------------------------------
// Snowballs in flight and the splats they leave on the screen.
// Instance data: i0 = (x, y, radius, type) type 0 ball, 1 splat
//                i1 = (seed, age, alpha, trail px)

export const BALL_VS = HEADER + `
layout(location = 0) in vec4 a_i0;
layout(location = 1) in vec4 a_i1;
uniform vec2 u_view;
out vec2 v_q;
flat out vec4 v_i0;
flat out vec4 v_i1;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  float r = a_i0.z;
  vec2 lo, hi;
  if (a_i0.w < 0.5) {
    lo = vec2(-1.2);
    hi = vec2(1.2);
  } else {
    lo = vec2(-2.1, -2.1);
    hi = vec2(2.1, 2.1 + a_i1.w / r + 1.6);
  }
  vec2 q = mix(lo, hi, c);
  v_q = q;
  v_i0 = a_i0;
  v_i1 = a_i1;
  vec2 p = a_i0.xy + q * r;
  vec2 ndc = p / u_view * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
`;

export const BALL_FS = HEADER + `
in vec2 v_q;
flat in vec4 v_i0;
flat in vec4 v_i1;
uniform float u_px;
uniform float u_time;
out vec4 o;
` + COMMON + `
float sdCapsule(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
const vec3 LIGHT = vec3(-0.45, -0.6, 0.66);

vec4 ball(vec2 q, float r, float seed) {
  float ang = atan(q.y, q.x);
  float lump = 1.0 + 0.07 * (vnoise(vec2(cos(ang), sin(ang)) * 2.5 + seed * 50.0) - 0.5) * 2.0;
  float rr = length(q) / lump;
  float aa = 1.5 / (r * u_px);
  float a = smoothstep(1.0, 1.0 - aa, rr);
  vec2 nq = q / lump;
  vec3 n = vec3(nq, sqrt(max(0.0, 1.0 - dot(nq, nq))));
  float diff = max(dot(n, normalize(LIGHT)), 0.0);
  vec3 col = mix(vec3(0.55, 0.63, 0.80), vec3(1.0), 0.18 + 0.82 * diff);
  col *= 0.9 + 0.1 * hash21(floor(q * r * 0.7) + seed * 99.0);
  col += pow(max(dot(reflect(-normalize(LIGHT), n), vec3(0, 0, 1)), 0.0), 24.0) * 0.25;
  return vec4(col * a, a);
}

float sdTaper(vec2 p, vec2 a, vec2 b, float ra, float rb) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}

vec4 splat(vec2 q, float r, float seed, float age, float trail) {
  float aa = 1.5 / (r * u_px);
  uint s0 = uint(seed * 4294967.0);
  float ang = atan(q.y, q.x);
  vec2 dir = vec2(cos(ang), sin(ang));
  // Packed main blob with a smooth organic wobble
  float ph = seed * 6.2831;
  float R = 0.72 + 0.09 * sin(2.0 * ang + ph * 3.0) + 0.06 * sin(3.0 * ang + ph * 7.0) +
            0.04 * sin(5.0 * ang + ph * 11.0) + 0.025 * sin(9.0 * ang + ph * 13.0);
  float d = length(q) - R;
  // Clumps knocked out around the rim
  for (int i = 0; i < 12; i++) {
    float a = rnd2(s0, uint(i) * 3u + 1u) * 6.2831;
    float dist = mix(0.8, 1.45, pow(rnd2(s0, uint(i) * 3u + 2u), 1.5));
    float cr = mix(0.04, 0.13, rnd2(s0, uint(i) * 3u + 3u)) * (1.6 - dist * 0.6);
    d = smin(d, length(q - vec2(cos(a), sin(a)) * dist) - cr, 0.06);
  }
  // A few short, blunt sprays
  for (int i = 0; i < 4; i++) {
    float a = rnd2(s0, uint(i) + 70u) * 6.2831;
    vec2 cdir = vec2(cos(a), sin(a));
    float len = mix(0.95, 1.2, rnd2(s0, uint(i) + 80u));
    d = smin(d, sdTaper(q, cdir * 0.55, cdir * len, 0.09, 0.035), 0.08);
  }
  // Drips that creep down from the bottom
  float dg = smoothstep(0.4, 5.0, age);
  for (int i = 0; i < 3; i++) {
    float x = mix(-0.5, 0.5, rnd2(s0, uint(i) + 40u));
    float len = mix(0.15, 0.8, rnd2(s0, uint(i) + 50u)) * dg;
    float w = mix(0.035, 0.07, rnd2(s0, uint(i) + 60u));
    vec2 a = vec2(x, 0.5);
    vec2 b = a + vec2(0.0, len);
    d = smin(d, sdTaper(q, a, b, w * 1.2, w), 0.1);
    d = smin(d, length(q - b) - w * 1.3, 0.04);
  }
  // Wet smear where it slid down
  float tr = trail / r;
  float smear = 1e3;
  if (tr > 0.01) {
    smear = sdTaper(q, vec2(0.0, -tr * 0.15), vec2(0.0, -tr), 0.5, 0.35);
    smear += (vnoise(q * 5.0 + seed * 9.0) - 0.5) * 0.15;
  }
  float thick = smoothstep(0.0, 0.32, -d);
  float a = smoothstep(aa, -aa, d);
  float sa = smoothstep(aa, -aa, smear) * (1.0 - a) * 0.22;
  vec2 g = vec2(dFdx(thick), dFdy(thick)) * r * u_px * 0.5;
  vec3 n = normalize(vec3(-g, 1.0));
  float diff = max(dot(n, normalize(LIGHT)), 0.0);
  vec3 col = mix(vec3(0.64, 0.72, 0.87), vec3(1.0), 0.4 + 0.6 * diff);
  col *= mix(0.86, 1.0, thick);
  // Packed-snow texture: soft lumps plus fine grain
  col *= 0.9 + 0.1 * vnoise(q * r * 0.22 + seed * 50.0);
  col *= 0.95 + 0.05 * hash21(floor(q * r * 0.8) + seed * 77.0);
  float gh = hash21(floor(q * r * 0.5) + seed * 13.0);
  if (gh > 0.978) {
    col += pow(0.5 + 0.5 * sin(u_time * (2.0 + gh * 4.0) + gh * 70.0), 16.0) * 0.7 * thick;
  }
  a *= mix(0.72, 1.0, thick);
  return vec4(col * a + vec3(0.85, 0.9, 1.0) * sa, a + sa);
}

void main() {
  float r = v_i0.z;
  vec4 c = v_i0.w < 0.5
    ? ball(v_q, r, v_i1.x)
    : splat(v_q, r, v_i1.x, v_i1.y, v_i1.w);
  c *= v_i1.z;
  if (c.a < 0.002) discard;
  o = c;
}
`;
