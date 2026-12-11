// Snowballs thrown at the screen: they fly in from the distance, splat on the
// glass, slowly slide down leaving a wet smear, then fade.

const FLOATS = 8; // per instance: i0 (x, y, r, type), i1 (seed, age, alpha, trail)
const MAX_INSTANCES = 80;

export class Snowballs {
  constructor() {
    this.queue = []; // pending throws: { at }
    this.balls = [];
    this.splats = [];
    this.data = new Float32Array(MAX_INSTANCES * FLOATS);
    this.count = 0;
    this.audio = null;
  }

  get busy() {
    return this.queue.length > 0 || this.balls.length > 0 || this.splats.length > 0;
  }

  throwAt(count, now, quiet = false) {
    let t = Math.max(now, this.queue.length ? this.queue[this.queue.length - 1].at : 0) + 0.05;
    for (let i = 0; i < count; i++) {
      this.queue.push({ at: t, quiet });
      // Bursts with the odd pause, like someone actually throwing
      t += Math.random() < 0.2 ? 0.5 + Math.random() * 0.5 : 0.12 + Math.random() * 0.3;
    }
  }

  clear() {
    this.queue.length = 0;
    this.balls.length = 0;
    this.splats.length = 0;
    this.count = 0;
  }

  update(dt, now, viewW, viewH, onImpact) {
    const base = Math.min(viewW, viewH);
    while (this.queue.length && this.queue[0].at <= now) {
      const q = this.queue.shift();
      const rImpact = base * (0.06 + Math.random() * 0.045);
      this.balls.push({
        start: [viewW * (0.25 + Math.random() * 0.5), viewH * (0.3 + Math.random() * 0.3)],
        end: [viewW * (0.08 + Math.random() * 0.84), viewH * (0.08 + Math.random() * 0.72)],
        arc: viewH * (0.08 + Math.random() * 0.14),
        dur: 0.45 + Math.random() * 0.3,
        t: 0,
        r: rImpact,
        seed: Math.random(),
        quiet: q.quiet,
      });
    }

    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.t += dt / b.dur;
      if (b.t >= 1) {
        this.balls.splice(i, 1);
        const s = {
          x: b.end[0],
          y: b.end[1],
          r: b.r * 1.3,
          seed: Math.random(),
          age: 0,
          vy: 0,
          trail: 0,
          life: 6 + Math.random() * 3,
          grip: 0.3 + Math.random() * 0.7,
        };
        this.splats.push(s);
        if (this.splats.length > 40) this.splats.shift();
        if (!b.quiet) this.thud(b.r / base);
        if (onImpact) onImpact(s.x, s.y, s.r);
      }
    }

    for (let i = this.splats.length - 1; i >= 0; i--) {
      const s = this.splats[i];
      s.age += dt;
      if (s.age > 0.7) {
        // Slides down slowly, sticking now and then
        const stick = 0.5 + 0.5 * Math.sin(s.age * 1.7 + s.seed * 20);
        s.vy = Math.min(s.vy + dt * 5 * s.grip * stick, 16 * s.grip);
        s.y += s.vy * dt;
        s.trail += s.vy * dt;
      }
      if (s.age > s.life) this.splats.splice(i, 1);
    }

    this.pack();
  }

  pack() {
    const d = this.data;
    let n = 0;
    for (const s of this.splats) {
      if (n >= MAX_INSTANCES) break;
      const pop = s.age < 0.1 ? 0.78 + 0.32 * Math.sin((s.age / 0.1) * Math.PI * 0.62) : 1;
      const alpha = 1 - smoothstep(s.life - 1.6, s.life, s.age);
      d.set([s.x, s.y, s.r * pop, 1, s.seed, s.age, alpha, s.trail], n * FLOATS);
      n++;
    }
    // Balls on top of splats
    for (const b of this.balls) {
      if (n >= MAX_INSTANCES) break;
      // Perspective: it comes from far away (z=12) to the glass (z=1)
      const z = 12 - 11 * b.t;
      const k = (1 / z - 1 / 12) / (1 - 1 / 12);
      const x = b.start[0] + (b.end[0] - b.start[0]) * k;
      const y = b.start[1] + (b.end[1] - b.start[1]) * k - b.arc * Math.sin(Math.PI * k);
      d.set([x, y, b.r / z, 0, b.seed, 0, Math.min(1, b.t * 6), 0], n * FLOATS);
      n++;
    }
    this.count = n;
  }

  thud(size) {
    try {
      if (!this.audio) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        this.audio = new Ctx();
      }
      const ctx = this.audio;
      if (ctx.state === 'suspended') ctx.resume();
      const t = ctx.currentTime;
      const len = Math.floor(ctx.sampleRate * 0.25);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 500 + Math.random() * 400;
      const gain = ctx.createGain();
      const vol = 0.18 + size * 1.2;
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      noise.connect(lp).connect(gain).connect(ctx.destination);
      noise.start(t);

      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(120, t);
      osc.frequency.exponentialRampToValueAtTime(50, t + 0.12);
      const og = ctx.createGain();
      og.gain.setValueAtTime(vol * 0.8, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(og).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.15);
    } catch (e) {
      // Audio is a nice-to-have
    }
  }

  dispose() {
    this.clear();
    if (this.audio) {
      this.audio.close().catch(() => {});
      this.audio = null;
    }
  }
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
