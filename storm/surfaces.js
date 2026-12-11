// Tracks the page elements snow can land on.
//
// Every surface gets a row in the pile atlas: a strip of heights along its top
// edge. The row belongs to the element, not to a spot on the screen, so when
// chat scrolls the snow rides along with its message. When an element scrolls
// out of its container or leaves the page while visible, its row "collapses":
// it stays alive for a moment while the engine crumbles it into falling powder.

export const MAX_ROWS = 254; // row + 1 must fit in a byte in the id map
export const ATLAS_W = 1024;
const TEXEL_PX = 2; // pile resolution along the edge, in CSS px
const COLLAPSE_S = 1.4;

// What snow lands on in CyTube, and how deep it can get there. `clip` is the
// scrolling container the element lives in.
export const SURFACE_SPECS = [
  { sel: '#messagebuffer > div', maxH: 7, clip: '#messagebuffer' },
  { sel: '#userlist .userlist_item', maxH: 5, clip: '#userlist' },
  { sel: '#videowrap', maxH: 26 },
  { sel: '#chatwrap', maxH: 16 },
  { sel: '#motdwrap', maxH: 22 },
  { sel: '#chatline', maxH: 6 },
  { sel: '[data-storm-surface]', maxH: 12 },
];

// Far-layer snow is hidden behind these, so it reads as falling behind them.
export const SOLID_SELECTORS = ['#ytapiplayer', '#videowrap .embed-responsive'];

const BOTTOM_KEY = 'screen-bottom';
const BOTTOM_MAX_H = 44;

export class Surfaces {
  constructor() {
    this.rows = new Map(); // key (Element | string) -> record
    this.free = [];
    for (let i = MAX_ROWS - 1; i >= 0; i--) this.free.push(i);
    // rows texture: MAX_ROWS wide, 4 tall, RGBA32F
    //   y=0: x, top, width, maxH
    //   y=1: texel count, active, collidable, seed
    //   y=2: clip x0, y0, x1, y1
    //   y=3: list of active row ids (x)
    this.data = new Float32Array(MAX_ROWS * 4 * 4);
    this.bands = new Float32Array(MAX_ROWS * 8);
    this.bandCount = 0;
    this.solids = new Float32Array(16 * 8);
    this.solidCount = 0;
    this.capRows = new Float32Array(MAX_ROWS);
    this.capCount = 0;
    this.listCount = 0;
    this.toClear = [];
    this.collapsing = [];
  }

  alloc(key, now) {
    const row = this.free.pop();
    if (row === undefined) return null;
    const rec = {
      row,
      key,
      x: 0,
      top: 0,
      w: 0,
      maxH: 0,
      clip: [0, 0, 0, 0],
      visible: false,
      collapseAt: 0,
      seen: now,
      seed: Math.random() * 100,
    };
    this.rows.set(key, rec);
    this.toClear.push(row);
    return rec;
  }

  release(rec) {
    this.rows.delete(rec.key);
    this.free.push(rec.row);
  }

  collapse(rec, now) {
    if (rec.collapseAt) return;
    rec.collapseAt = now;
    rec.visible = false;
  }

  // Crumble everything (e.g. `/storm pile off`).
  collapseAll(now) {
    for (const rec of this.rows.values()) {
      if (rec.visible) this.collapse(rec, now);
      else if (!rec.collapseAt) this.release(rec);
    }
  }

  clear() {
    for (const rec of [...this.rows.values()]) this.release(rec);
  }

  // Find surfaces and lay out this frame's data. `track` false means no new
  // rows are made and existing ones collapse (piles are off).
  update(now, viewW, viewH, track) {
    const view = [0, 0, viewW, viewH];
    const seenStamp = now;

    if (track) {
      for (const spec of SURFACE_SPECS) {
        let clip = view;
        if (spec.clip) {
          const c = document.querySelector(spec.clip);
          if (!c) continue;
          const cr = c.getBoundingClientRect();
          clip = intersect(view, [cr.left, cr.top, cr.right, cr.bottom]);
          if (!clip) continue;
        }
        const els = document.querySelectorAll(spec.sel);
        for (const el of els) {
          const r = el.getBoundingClientRect();
          let rec = this.rows.get(el);
          const visible =
            r.width >= 8 &&
            r.height > 0 &&
            r.top >= clip[1] - 1 &&
            r.top <= clip[3] &&
            r.right > clip[0] &&
            r.left < clip[2];
          if (!visible) {
            if (rec) {
              rec.seen = seenStamp;
              if (rec.visible) this.collapse(rec, now);
            }
            continue;
          }
          if (rec && rec.collapseAt) {
            // Came back after collapsing: start a fresh pile
            this.release(rec);
            rec = null;
          }
          if (!rec) {
            rec = this.alloc(el, now);
            if (!rec) continue;
          }
          rec.seen = seenStamp;
          rec.visible = true;
          const maxH = Number(el.dataset && el.dataset.stormSurface) || spec.maxH;
          rec.x = r.left;
          rec.top = r.top;
          rec.w = r.width;
          rec.maxH = maxH;
          rec.clip = clip;
        }
      }

      // The bottom of the screen
      let bottom = this.rows.get(BOTTOM_KEY);
      if (!bottom) bottom = this.alloc(BOTTOM_KEY, now);
      if (bottom) {
        bottom.seen = seenStamp;
        bottom.visible = true;
        bottom.x = 0;
        bottom.top = viewH;
        bottom.w = viewW;
        bottom.maxH = BOTTOM_MAX_H;
        bottom.clip = [0, -100, viewW, viewH];
      }
    }

    // Anything not seen this frame is gone (removed, hidden or piles off)
    this.collapsing.length = 0;
    for (const rec of [...this.rows.values()]) {
      if (rec.seen !== seenStamp && !rec.collapseAt) {
        if (rec.visible) this.collapse(rec, now);
        else this.release(rec);
      }
      if (rec.collapseAt) {
        if (now - rec.collapseAt > COLLAPSE_S) {
          this.release(rec);
        } else {
          this.collapsing.push(rec);
        }
      }
    }

    this.pack();
  }

  pack() {
    const d = this.data;
    d.fill(0);
    const W = MAX_ROWS * 4;
    this.bandCount = 0;
    this.capCount = 0;
    let list = 0;
    for (const rec of this.rows.values()) {
      const i = rec.row * 4;
      const n = Math.max(2, Math.min(ATLAS_W, Math.ceil(rec.w / TEXEL_PX)));
      d[i] = rec.x;
      d[i + 1] = rec.top;
      d[i + 2] = Math.max(rec.w, 1);
      d[i + 3] = rec.maxH;
      d[W + i] = n;
      d[W + i + 1] = 1;
      d[W + i + 2] = rec.visible ? 1 : 0;
      d[W + i + 3] = rec.seed;
      d[2 * W + i] = rec.clip[0];
      d[2 * W + i + 1] = rec.clip[1];
      d[2 * W + i + 2] = rec.clip[2];
      d[2 * W + i + 3] = rec.clip[3];
      d[3 * W + list * 4] = rec.row;
      list++;
      this.capRows[this.capCount++] = rec.row;
    }
    this.listCount = list;

    // Collision bands. Later bands win where they overlap, so the screen
    // bottom (whose band is tall) goes first and real elements draw over it.
    const bottom = this.rows.get(BOTTOM_KEY);
    if (bottom) this.packBand(bottom);
    for (const rec of this.rows.values()) {
      if (rec !== bottom) this.packBand(rec);
    }
  }

  packBand(rec) {
    if (!rec.visible) return;
    const x0 = Math.max(rec.x, rec.clip[0]);
    const x1 = Math.min(rec.x + rec.w, rec.clip[2]);
    const y0 = rec.top - rec.maxH - 6;
    const y1 = Math.min(rec.top + 12, rec.clip[3]);
    if (x1 <= x0 || y1 <= y0) return;
    this.bands.set([x0, y0, x1, y1, (rec.row + 1) / 255, 0, 0, 0], this.bandCount * 8);
    this.bandCount++;
  }

  updateSolids(viewW, viewH) {
    this.solidCount = 0;
    for (const sel of SOLID_SELECTORS) {
      const el = document.querySelector(sel);
      if (!el || this.solidCount >= 16) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const b = this.solidCount * 8;
      this.solids.set([r.left, r.top, r.right, r.bottom, 0, 0, 0, 1], b);
      this.solidCount++;
    }
  }

  // Rows that intersect a circle, with the u range covered.
  rowsNear(x, y, radius, out) {
    for (const rec of this.rows.values()) {
      if (!rec.visible) continue;
      if (Math.abs(rec.top - y) > radius + rec.maxH) continue;
      const u0 = (x - radius - rec.x) / rec.w;
      const u1 = (x + radius - rec.x) / rec.w;
      if (u1 < 0 || u0 > 1) continue;
      out.push({ row: rec.row, u0: Math.max(0, u0), u1: Math.min(1, u1) });
    }
    return out;
  }
}

function intersect(a, b) {
  const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return r[2] > r[0] && r[3] > r[1] ? r : null;
}
