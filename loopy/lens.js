// A low resolution vector field, not a capture of the screen. The browser
// samples the live backdrop (including embeds) at the red/green offsets.
const FILTERS = `
<svg width="0" height="0" aria-hidden="true" style="position:absolute">
  <defs>
    <filter id="ego-glass" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
      <feImage preserveAspectRatio="none" result="field"/>
      <feDisplacementMap in="SourceGraphic" in2="field" xChannelSelector="R" yChannelSelector="G" result="bent"/>
      <feOffset in="bent"/>
      <feColorMatrix values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red"/>
      <feOffset in="bent"/>
      <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue"/>
      <feColorMatrix in="bent" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"/>
      <feBlend in2="red" mode="screen"/>
      <feBlend in2="blue" mode="screen"/>
    </filter>
    <filter id="ego-ink" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
      <feImage preserveAspectRatio="none" result="drips"/>
      <feDisplacementMap in="SourceGraphic" in2="drips" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  </defs>
</svg>`;

const { sin, cos, abs, hypot, min, max } = Math;

export function createLens(root) {
  root.insertAdjacentHTML('beforeend', FILTERS);
  const glass = document.createElement('div');
  glass.className = 'ego-glass';
  root.append(glass);
  const map = root.querySelector('feImage');
  const displacement = root.querySelector('#ego-glass feDisplacementMap');
  const [red, blue] = root.querySelectorAll('feOffset');
  const drips = root.querySelector('#ego-ink feDisplacementMap');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  let image;

  // A strip of long, narrow drips bends individual glyphs without wrapping
  // text in spans or disturbing links, emotes and the chat scroll position.
  canvas.width = 194;
  canvas.height = 8;
  const ink = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < ink.data.length; i += 4) {
    const phase = i / 4 % canvas.width + Math.floor(i / 4 / canvas.width) * .36;
    ink.data[i] = 128;
    ink.data[i + 1] = 128 + 105 * sin(phase * .62) ** 7 + 18 * cos(phase * .29);
    ink.data[i + 3] = 255;
  }
  ctx.putImageData(ink, 0, 0);
  root.querySelector('#ego-ink feImage').setAttribute('href', canvas.toDataURL());

  // Software compositing and engines without SVG backdrop filters get a
  // single displacement pass on the live panels rather than the entire tab.
  let targets, focus;
  function usePanels() {
    if (targets) return;
    targets = document.querySelectorAll('#main, #motdwrap, #playlistrow');
    if (!targets.length) targets = document.querySelectorAll('#chatwrap, #videowrap');
    const filter = root.querySelector('#ego-glass');
    while (filter.children.length > 2) filter.lastElementChild.remove();
    glass.remove();
  }
  function clear() {
    if (!focus) return;
    focus.classList.remove('ego-surface');
    focus.style.removeProperty('--ego-lens');
    focus = null;
  }

  // Painting several full-width SVG filters can be slow on software GPUs.
  // Keep the distortion on the most visible section, with a small bias for
  // the current one so breathing panels don't trade places every frame.
  function focusPanel(viewHeight) {
    let best = 0, next, bounds;
    for (const el of targets) {
      const box = el.getBoundingClientRect();
      const visible = min(viewHeight, box.bottom) - max(0, box.top);
      const score = box.width * visible * (el === focus ? 1.2 : 1);
      if (score > best) {
        next = el;
        bounds = box;
        best = score;
      }
    }
    if (focus !== next) {
      clear();
      focus = next;
      focus?.classList.add('ego-surface');
    }
    return bounds;
  }

  function resize(w, h) {
    const unit = max(w, h) / 160;
    canvas.width = max(1, Math.round(w / unit));
    canvas.height = max(1, Math.round(h / unit));
    image = ctx.createImageData(canvas.width, canvas.height);
  }

  function draw({ w, h, time, flow, trip, tunnel, seed, pointer, waves }) {
    const t = time + seed;
    const short = min(w, h);
    const offset = trip * min(11, short * .012);
    const rx = offset * sin(.87 * t);
    const ry = offset * cos(.61 * t);
    drips.setAttribute('scale', trip * (27 + 23 * sin(t * 1.55)));
    const color = 'saturate(' + (1 + trip * .8) + ') hue-rotate(' +
      (flow * 28 * sin(t * .32) + trip * 128 * sin(t * .55)) + 'deg)';
    const effect = 'url("#ego-glass") ' + color;
    let left = 0, top = 0;
    if (targets) {
      const bounds = focusPanel(h);
      if (!bounds) return;
      ({ left, top } = bounds);
      w = bounds.width;
      h = bounds.height;
      focus.style.setProperty('--ego-lens', effect);
    } else {
      red.setAttribute('dx', rx);
      red.setAttribute('dy', ry);
      blue.setAttribute('dx', -rx);
      blue.setAttribute('dy', -ry);
      glass.style.backdropFilter = effect;
    }

    // Encode only as much range as needed to keep the early bends subpixel.
    const strength = short * (.016 * flow + .063 * trip) * (1 - .63 * tunnel);
    const scale = 2 + strength * 4 + short * .15 * flow + max(w, h) * .96 * tunnel;
    const amplitude = 255 / scale;
    const twist = .23 * sin(.48 * t) + .065 * cos(.24 * t);
    const zoom = 1 / (.68 + .055 * sin(t * .7));
    const c = cos(twist) * zoom;
    const s = sin(twist) * zoom;
    const { width, height, data } = image;
    let i = 0;
    for (let row = 0; row < height; row++) {
      const y = (row + .5) / height;
      const py = top + y * h;
      const ay = (y - .5) * 2;
      const wave = sin(y * 8 + t * .83) + .48 * cos(y * 17 - t * .54);
      for (let col = 0; col < width; col++) {
        const x = (col + .5) / width;
        const px = left + x * w;
        const ax = (x - .5) * 2;
        let dx = strength * (wave + .52 * sin(x * 10 + y * 6 + t));
        let dy = strength * (sin(x * 9 + wave + t * .65) +
          .63 * sin(x * 17 - y * 5 - t * .91));

        // A moving magnifying lens with a slight tangential pull.
        const mx = px - pointer.x;
        const my = py - pointer.y;
        const d2 = (mx * mx + my * my) / (short * short);
        const pull = flow * pointer.weight * .82 / (1 + 1300 * d2 * d2);
        dx -= pull * (mx + my * .48);
        dy -= pull * (my - mx * .48);

        for (const ripple of waves) {
          const ox = px - ripple.x;
          const oy = py - ripple.y;
          const distance = hypot(ox, oy) || 1;
          const band = (distance - ripple.radius) / (short * .055);
          if (abs(band) > 3) continue;
          const push = ripple.force * sin(band * 3) / ((1 + band * band) * distance);
          dx += ox * push;
          dy += oy * push;
        }

        // Each smaller, rotated rectangle maps to the outside of the
        // viewport. Recursing into its centre gives a live Droste tunnel.
        if (tunnel > 0) {
          let u = ax, v = ay;
          for (let j = 0; j < 7; j++) {
            const nx = c * u - s * v;
            const ny = s * u + c * v;
            if (max(abs(nx), abs(ny)) >= 1) break;
            u = nx;
            v = ny;
          }
          dx += (u - ax) * w * .5 * tunnel;
          dy += (v - ay) * h * .5 * tunnel;
        }

        // Curl the edges back onto the screen instead of sampling empty pixels.
        data[i++] = 127.5 + amplitude * dx * min(1, (1 - abs(ax)) * 4);
        data[i++] = 127.5 + amplitude * dy * min(1, (1 - abs(ay)) * 4);
        data[i++] = 128;
        data[i++] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    map.setAttribute('href', canvas.toDataURL());
    displacement.setAttribute('scale', scale);
  }
  return { resize, draw, usePanels, clear };
}
