// Shared by the channel and the standalone preview. Keep the image URLs
// relative to this module so a pinned CDN build uses its own artwork.
const ghost = new URL('../Images/ghost-banri.png', import.meta.url);
const spinner = new URL('../Images/SpinzakuSlow.webp', import.meta.url);
const random = (min, max) => min + Math.random() * (max - min);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function layer(className) {
  const el = document.createElement('div');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  document.documentElement.append(el);
  return el;
}

let apparition;
let nextVisit;
let expiry;

export const banri = {
  handleCommand([minutes, percent] = []) {
    banri.stop();
    if (minutes === 'off') return;
    const duration = Number(minutes);
    const rate = Number(percent);
    const chance = rate >= 0 && rate <= 100 ? rate / 100 : 0.5;
    if (chance === 0) return;

    function visit() {
      if (Math.random() < chance) haunt();
      nextVisit = setTimeout(visit, random(15000, 32000));
    }

    visit();
    const minutesToRun = duration > 0 && Number.isFinite(duration) ? duration : 10;
    expiry = setTimeout(banri.stop, Math.min(minutesToRun * 60000, 2147483647));
  },
  stop() {
    clearTimeout(nextVisit);
    clearTimeout(expiry);
    apparition?.remove();
    apparition = null;
  },
};

function haunt() {
  apparition?.remove();
  const spirit = layer('c-effect__banri');
  apparition = spirit;
  // The same percentages on the viewport and the ghost keep the whole
  // silhouette in bounds, even if the viewer rotates their phone mid-visit.
  spirit.style.setProperty('--x', random(6, 94) + '%');
  spirit.style.setProperty('--y', random(10, 90) + '%');
  spirit.style.setProperty('--drift', (Math.random() < 0.5 ? -1 : 1) * 8 + '%');
  const img = new Image();
  img.alt = '';
  img.onload = () => {
    if (spirit !== apparition) return;
    // The PNG is already half transparent. A second exposure both brings
    // out the face and leaves a faint silhouette behind as he dissolves.
    spirit.append(img.cloneNode(), img);
    spirit.addEventListener('animationend', (event) => {
      if (event.target === spirit) spirit.remove();
    });
  };
  img.onerror = () => spirit.remove();
  img.src = ghost;
}

// Coordinates 0 and 1 put opposite edges of the sprite flush with the screen.
// Keep viewport and element units in the keyframes so a resize needs no restart.
function translate(x, y) {
  return `translate(calc((100vw - 100%) * ${x}), calc((100dvh - 100%) * ${y}))`;
}

function straightPass(reverse) {
  const ends = ['100vw', '-100%'];
  if (reverse) ends.reverse();
  return ends.map((x) => ({ transform: `translate(${x}, calc(50dvh - 50%))` }));
}

function flight(reverse) {
  // Launch from a random point on a horizontal or vertical edge. Limit
  // the slope in screen units so even a wide or tall screen gets all four walls.
  const vertical = Math.random() < 0.5;
  const top = Math.random() < 0.5;
  let x = vertical ? random(0.15, 0.85) : (reverse ? 0 : 1);
  let y = vertical ? (top ? 0 : 1) : random(0.15, 0.85);
  let vx = (reverse ? 1 : -1) * (vertical ? random(0.72, 1.35) : 1);
  let vy = (top ? 1 : -1) * (vertical ? 1 : random(0.72, 1.35));
  // At 46vmin tall the sprite is up to 54.12vmin wide. Allow a full exit on either axis.
  const clearance = 1.18;
  let time = clearance;
  const points = [{ transform: translate(x - vx * time, y - vy * time), offset: 0 }];
  const hits = Math.floor(random(5, 8));

  for (let i = 0; i <= hits; i++) {
    const tx = ((vx > 0 ? 1 : 0) - x) / vx;
    const ty = ((vy > 0 ? 1 : 0) - y) / vy;
    const dt = Math.min(tx, ty);
    // Snap contact to the wall to avoid accumulating floating-point error.
    x = tx <= ty ? (vx > 0 ? 1 : 0) : x + vx * dt;
    y = ty <= tx ? (vy > 0 ? 1 : 0) : y + vy * dt;
    const pace = 1 + i * 0.09;
    time += dt / pace;
    if (i === hits) {
      // Leave through the last wall, including at the shallowest angle.
      const exit = clearance / (tx <= ty ? Math.abs(vx) : Math.abs(vy));
      time += exit / pace;
      points.push({ transform: translate(x + vx * exit, y + vy * exit), offset: time });
      break;
    }
    const wall = tx <= ty ? (vx > 0 ? 'right' : 'left') : (vy > 0 ? 'bottom' : 'top');
    points.push({ transform: translate(x, y), offset: time, wall });
    if (tx <= ty) vx *= -1;
    if (ty <= tx) vy *= -1;
  }
  for (const point of points) point.offset /= time;
  return points;
}

// Milliseconds for the full flight, including entry and exit.
const durations = {
  bounce: { vf: 1200, f: 3100, n: 4400, s: 6200, vs: 8800 },
  straight: { vf: 300, f: 1000, n: 2000, s: 4000, vs: 8000 },
};
const active = new Set();

export const spinzaku = {
  handleCommand(args = []) {
    if (args[0] === 'off') return spinzaku.stop();
    if (reducedMotion()) return;
    const [mode, type = 'n', extra] =
      args[0] === 'straight' || args[0] === 'bounce' ? args : ['bounce', ...args];
    if (extra || !/^r?(vf|f|n|s|vs)$/.test(type)) return;
    const straight = mode === 'straight';
    const reverse = args.length ? type.startsWith('r') : Math.random() < 0.5;
    const duration = durations[mode][type.replace(/^r/, '')];
    const path = straight ? straightPass(reverse) : flight(reverse);

    // Bound both pending image loads and simultaneous flights during bursts.
    if (active.size >= 5) release(active.values().next().value);
    const stage = layer('c-spinzaku-stage');
    active.add(stage);
    const img = new Image();
    img.alt = '';
    img.className = 'c-effect__spinzaku';
    img.onerror = () => release(stage);
    img.onload = () => {
      if (!active.has(stage)) return;
      for (const { wall, transform, offset } of path) {
        if (!wall) continue;
        const hit = document.createElement('div');
        hit.className = 'c-spinzaku-hit ' + wall;
        hit.style.transform = transform;
        hit.style.setProperty('--delay', offset * duration + 'ms');
        stage.append(hit);
      }
      stage.append(img);
      const animation = img.animate(path, { duration, fill: 'both' });
      animation.onfinish = () => release(stage);
    };
    img.src = spinner;
  },
  stop() {
    for (const stage of active) release(stage);
  },
};

function release(stage) {
  if (!active.delete(stage)) return;
  for (const animation of stage.getAnimations({ subtree: true })) animation.cancel();
  stage.remove();
}
