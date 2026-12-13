import { createLens } from './lens.js';
import { createPatterns } from './patterns.js';

const clamp = x => Math.max(0, Math.min(1, x));
function rise(a, b, t) {
  const p = clamp((t - a) / (b - a));
  return p * p * (3 - 2 * p);
}

// Keep the fragment references in the page, not relative to the CDN stylesheet.
const STYLE = `
html.ego-active { overflow-x: clip; }
.ego-layer, .ego-glass, .ego-patterns {
  position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none;
}
.ego-layer { z-index: 100020; overflow: hidden; }
.ego-glass, .ego-patterns { position: absolute; }
.ego-trail {
  position: absolute; pointer-events: none;
  mask-image: radial-gradient(ellipse farthest-side, black 28%, transparent);
}
.ego-panel { transform: var(--ego-bend); }
.ego-surface { filter: var(--ego-lens); }
.ego-melt { filter: url("#ego-ink"); text-shadow: var(--ego-trace); }
.ego-fallback {
  background: repeating-radial-gradient(ellipse, #6ef7ff33, transparent 7%, #ff57c044 12%, transparent 15%),
    repeating-conic-gradient(#ff7a1d44, transparent 9deg, #654bfb55 18deg, transparent 30deg);
  animation: ego-turn 32s linear infinite;
}
@keyframes ego-turn { to { transform: rotate(1turn) scale(1.65); } }
.ego-exit {
  position: fixed; z-index: 2147483646; top: 12px; right: 14px;
  display: flex; align-items: center; gap: 10px;
  font: 600 13px/1.2 system-ui,sans-serif; background: #11131e; color: white;
  border: 1px solid #c1c8dc; box-shadow: 0 3px 14px #0008; border-radius: 8px;
  padding: 7px 10px; cursor: pointer;
}
.ego-exit:focus-visible, .ego-exit:hover { outline: 2px solid #93f9ee; outline-offset: 2px; }
.ego-exit span { border: 1px solid #747c93; padding: 2px 4px; border-radius: 4px; font-size: 11px; }
`;

// Echo actual past frames when a native video is available. The canvas is
// display-only: no pixel reads, network requests, or cloned media players.
function videoTrail(layer) {
  const canvas = document.createElement('canvas');
  canvas.className = 'ego-trail';
  canvas.width = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  layer.append(canvas);
  let previous = null;
  let unavailable = null;
  let last = 0;
  return ({ time, trip, tunnel, w, h }) => {
    if (time - last < .085 && time >= last) return;
    last = time;
    const video = trip > .08 && document.querySelector('#videowrap video');
    if (!video || !video.videoWidth || video.readyState < 2 || video === unavailable) {
      canvas.hidden = true;
      previous = null;
      return;
    }
    const r = video.getBoundingClientRect();
    canvas.hidden = !r.width || !r.height || r.top > h || r.bottom < 0;
    if (canvas.hidden) return;
    if (previous !== video) {
      canvas.height = Math.max(1, Math.min(800, Math.round(480 * r.height / r.width)));
      previous = video;
    }
    Object.assign(canvas.style, {
      left: r.left + Math.sin(time * 1.8) * trip * w * .035 + 'px',
      top: r.top + Math.cos(time * 1.2) * trip * h * .04 + 'px',
      width: r.width + 'px', height: r.height + 'px',
      opacity: trip * (.45 - tunnel * .3), filter: 'hue-rotate(125deg) saturate(2)',
    });
    ctx.globalAlpha = .37;
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      // Some protected players cannot supply frames. Leave playback alone.
      unavailable = video;
      canvas.hidden = true;
    }
  };
}

export function startEgo({ onExit, clock } = {}) {
  const start = performance.now();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced.matches) return () => {};
  const layer = document.createElement('div');
  layer.className = 'ego-layer';
  layer.setAttribute('aria-hidden', 'true');
  const style = document.createElement('style');
  style.textContent = STYLE;
  layer.append(style);
  const trail = videoTrail(layer);
  const lens = createLens(layer);
  const canvas = document.createElement('canvas');
  canvas.className = 'ego-patterns';
  layer.append(canvas);
  let patterns;
  try {
    patterns = createPatterns(canvas);
  } catch (error) {
    console.warn('[loopy] Using the CSS pattern fallback', error);
  }
  if (!patterns) canvas.classList.add('ego-fallback');
  if (!patterns || patterns.software || !CSS.supports('backdrop-filter', 'url("#ego-glass")')) {
    lens.usePanels();
  }
  const exit = document.createElement('button');
  exit.type = 'button';
  exit.className = 'ego-exit';
  exit.innerHTML = 'Exit Loopy <span>Esc</span>';
  exit.title = 'Stop this effect on your screen only';

  const panels = [...document.querySelectorAll('#videowrap, #chatwrap, #motdwrap, #playlistrow')];
  const chat = document.getElementById('messagebuffer');
  const pointer = { x: 0, y: 0, weight: 0 };
  const waves = [];
  const pulses = new Set();
  const events = new AbortController();
  const { signal } = events;
  let w, h, request, lastDraw = 0, lastFrame = 0, quality = 1, cycle = -1;
  let seed, reset = false, spread = false, pointerTime = -Infinity;
  let slow = 0;

  function resize() {
    w = Math.max(1, innerWidth);
    h = Math.max(1, innerHeight);
    lens.resize(w, h);
  }

  // Let the colour return through a single real chat line. The other rows
  // only catch it after the three-second lull. Never rewrite chat HTML.
  function pulse(row, delay, count) {
    const animation = row.animate([
      { transform: 'none', textShadow: 'none' },
      { transform: 'translateX(3%) scale(1.05, 1.35)', color: '#adfff0',
        textShadow: '-4px 0 3px #04f5ff, 4px 0 3px #ee30cc' },
      { transform: 'none', textShadow: 'none' },
    ], { duration: 1500, delay, iterations: count, easing: 'ease-in-out' });
    pulses.add(animation);
    animation.onfinish = () => pulses.delete(animation);
  }
  function pulseChat(single) {
    if (!chat) return;
    const box = chat.getBoundingClientRect();
    let n = 0;
    for (let row = chat.lastElementChild; row && n < (single ? 1 : 10); row = row.previousElementSibling) {
      const r = row.getBoundingClientRect();
      if (!r.height || r.top >= box.bottom || r.bottom <= box.top) continue;
      pulse(row, n++ * 205, 2);
    }
  }

  const observer = new MutationObserver(records => {
    if (!records.some(record => record.addedNodes.length)) return;
    const box = chat.getBoundingClientRect();
    const row = chat.lastElementChild?.getBoundingClientRect();
    if (!row?.height) return;
    const x = Math.max(0, Math.min(w, box.left + box.width * .6));
    const y = Math.max(0, Math.min(h, box.bottom, row.top + row.height / 2));
    if (waves.length === 4) waves.shift();
    waves.push({ x, y, born: performance.now() });
  });

  function frame(now) {
    if (signal.aborted) return;
    request = requestAnimationFrame(frame);
    // Keep the lens small and limit updates on slower clients.
    if (lastFrame && now - lastFrame > 46 && now - lastFrame < 1500) slow++;
    else slow = Math.max(0, slow - 1);
    if (slow > 8) {
      quality = Math.max(.35, quality * .65);
      lens.usePanels();
      slow = 0;
    }
    lastFrame = now;
    if (now - lastDraw < (quality < .5 ? 48 : 30)) return;
    lastDraw = now;
    const time = clock ? clock() : Math.max(0, (now - start) / 1000);
    const t = time % 63;
    const round = Math.floor(time / 63);
    if (cycle !== round) {
      cycle = round;
      seed = 20 * Math.random();
      spread = false;
    }
    const lull = t >= 60;
    if (lull !== reset) {
      reset = lull;
      if (reset) {
        lens.clear();
        pulseChat(true);
        waves.length = 0;
      }
    }
    if (cycle && !spread && t < 3) {
      spread = true;
      pulseChat(false);
    }

    // Breathing → liquid → kaleidoscope → tunnel → sudden clarity.
    const fade = 1 - rise(59.35, 60, t);
    const flow = (.08 + .92 * rise(0, 22, t)) * fade;
    const trip = (.19 * rise(9, 24, t) + .81 * rise(23, 47, t)) * fade;
    const tunnel = rise(42, 52, t) * fade;
    layer.hidden = lull;
    const breath = Math.sin(time * 1.18 + seed);
    for (const [i, panel] of panels.entries()) {
      const bend = (i % 2 ? -1 : 1) * flow;
      const angle = bend * Math.sin(time * .75 + seed + i * .5);
      const zoom = 1 + bend * breath * (.042 + trip * .052);
      const transform = 'perspective(900px) rotateX(' + (angle * 8) +
        'deg) rotateY(' + (bend * breath * 8) + 'deg) rotate(' +
        (angle * (1.4 + 3 * trip)) + 'deg) scale(' + zoom + ')';
      panel.style.setProperty('--ego-bend', lull ? 'none' : transform);
    }
    chat?.classList.toggle('ego-melt', trip > .02);
    if (lull) return;
    if (trip > .02 && chat) {
      const streak = trip * Math.sin(time * 1.5) * 9;
      chat.style.setProperty('--ego-trace',
        `${streak}px 3px 2px #f847c77a, ${-streak}px -3px 2px #26ffef88`);
    }
    pointer.weight = 1 - rise(350, 2200, now - pointerTime);
    for (let i = waves.length - 1; i >= 0; i--) {
      const wave = waves[i];
      const age = (now - wave.born) / 1000;
      if (age > 2.8) {
        waves.splice(i, 1);
        continue;
      }
      wave.life = (1 - rise(.25, 2.8, age)) * (.25 + flow * .75);
      wave.radius = age * Math.max(w, h) * .59;
      wave.force = wave.life * Math.min(w, h) * .034;
    }
    const state = { time, w, h, flow, trip, tunnel, seed, waves, pointer, quality };
    trail(state);
    lens.draw(state);
    if (trip > 0 || waves.length) {
      canvas.style.opacity = patterns ? fade : trip * .86;
      patterns?.draw(state);
    } else canvas.style.opacity = 0;
  }

  function dispose() {
    if (signal.aborted) return;
    events.abort();
    cancelAnimationFrame(request);
    observer.disconnect();
    for (const animation of pulses) animation.cancel();
    for (const panel of panels) {
      panel.classList.remove('ego-panel');
      panel.style.removeProperty('--ego-bend');
    }
    chat?.classList.remove('ego-melt');
    chat?.style.removeProperty('--ego-trace');
    document.documentElement.classList.remove('ego-active');
    lens.clear();
    layer.remove();
    exit.remove();
    patterns?.dispose();
  }

  const stop = onExit || dispose;
  exit.addEventListener('click', stop, { signal });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') stop();
  }, { capture: true, signal });
  reduced.addEventListener('change', () => { if (reduced.matches) stop(); }, { signal });
  window.addEventListener('resize', resize, { signal });
  window.addEventListener('pointermove', event => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointerTime = performance.now();
  }, { passive: true, signal });
  if (chat) observer.observe(chat, { childList: true });
  document.body.append(layer, exit);
  document.documentElement.classList.add('ego-active');
  for (const panel of panels) panel.classList.add('ego-panel');
  resize();
  request = requestAnimationFrame(frame);
  return dispose;
}
