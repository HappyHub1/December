// Mod control panel: buttons for every effect command, so nobody has to
// remember the syntax. Each button sends the same chat command a mod would
// type, so it reaches every viewer the usual way.
//
// december.js loads this on the first click of the "Mod panel" button and
// calls toggleModPanel(ctx). ctx = {
//   send(msg)              send a chat message
//   users()                names in the userlist
//   stormState()           the running storm's settings, or null
//   snowballMode()         'on' | 'quiet' | 'off' for this viewer
//   snowballFights()       true while a mod-started snowball fight is on
//   setSnowballMode(mode)
//   punchCharacters()      ['ami', ...]
//   companionModels()      ['haruhi', ...]
//   onClose()              the panel closed itself
// }

const STORE_KEY = 'december_modpanel';
const SOUNDBOARD = [
  'aim', 'discord', 'discordcall', 'intel', 'mongolian', 'msteams', 'ohno',
  'sex', 'skype', 'slack', 'steam', 'tooslow', 'wow',
];
const SPINZAKU = [
  ['n', 'Normal'], ['s', 'Slow'], ['vs', 'Very slow'], ['f', 'Fast'], ['vf', 'Very fast'],
];
const COMPANION = [
  'dance', 'vibe', 'stop', 'wave', 'stretch', 'sit', 'sleep', 'wake',
  'walk', 'left', 'right', 'jump', 'hop', 'yeet', 'drop',
];

let root = null;
let timer = null;

export function toggleModPanel(ctx) {
  if (root) {
    closePanel();
    return false;
  }
  openPanel(ctx);
  return true;
}

function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function save(patch) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.assign(load(), patch)));
  } catch (e) {
    // Private mode etc.; the panel just won't remember
  }
}

let onClose = null;
let onResize = null;

function closePanel() {
  if (timer) clearInterval(timer);
  timer = null;
  if (onResize) window.removeEventListener('resize', onResize);
  onResize = null;
  if (root) root.remove();
  root = null;
  if (onClose) onClose();
  onClose = null;
}

// ---------------------------------------------------------------------------
// Tiny DOM helpers. User-provided text only ever goes in via textContent or
// .value, never as HTML.

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

function openPanel(ctx) {
  onClose = ctx.onClose;
  const saved = load();
  const collapsed = new Set(saved.collapsed || ['interactive', 'sound', 'polls']);

  const send = (msg) => {
    ctx.send(msg);
    flash(msg);
  };
  const btn = (label, cmd, cls = '') =>
    el('button', { class: 'dmp-b ' + cls, title: cmd, on: { click: () => send(cmd) } }, label);
  const off = (cmd) => btn('Off', cmd, 'dmp-off');
  const row = (...kids) => el('div', { class: 'dmp-row' }, ...kids);
  const label = (t) => el('span', { class: 'dmp-l' }, t);
  const num = (value, min, max, width = 46) =>
    el('input', { type: 'number', value, min, max, class: 'dmp-in', style: `width:${width}px` });
  const text = (placeholder, width) =>
    el('input', { type: 'text', placeholder, class: 'dmp-in', style: width ? `width:${width}px` : 'flex:1' });
  const select = (options, value) => {
    const s = el('select', { class: 'dmp-in' });
    for (const o of options) {
      const [v, t] = Array.isArray(o) ? o : [o, o];
      s.append(el('option', { value: v }, t));
    }
    if (value !== undefined) s.value = value;
    return s;
  };
  const go = (label, build, cls = '') =>
    el('button', {
      class: 'dmp-b dmp-go ' + cls,
      on: {
        click: () => {
          const cmd = build();
          if (cmd) send(cmd);
        },
      },
    }, label);
  const clean = (s) => String(s).replace(/\s+/g, ' ').trim();

  const sections = [];
  const section = (id, title, ...rows) => sections.push({ id, title, rows });

  // ---------------- Storm
  const stormStatus = el('div', { class: 'dmp-status' });
  const stormLevel = el('input', { type: 'range', min: 1, max: 30, value: 4, class: 'dmp-range' });
  const stormLevelOut = el('b', { class: 'dmp-val' }, '4');
  stormLevel.addEventListener('input', () => (stormLevelOut.textContent = stormLevel.value));
  section('storm', 'Storm',
    stormStatus,
    row(label('Level'), stormLevel, stormLevelOut, go('Set', () => '/storm ' + stormLevel.value)),
    row(...[2, 4, 6, 10, 15, 20, 30].map((n) => btn(String(n), '/storm ' + n, n > 10 ? 'dmp-hot' : ''))),
    row(label('Wind'), btn('← Left', '/storm left'), btn('Calm', '/storm calm'), btn('Right →', '/storm right')),
    row(label('Strength'), btn('Light', '/storm light'), btn('Windy', '/storm windy'),
      btn('Strong', '/storm strong'), btn('Fierce', '/storm fierce')),
    row(label('Gusts'), btn('Gusty', '/storm gusty'), btn('Steady', '/storm steady'),
      label('Piles'), btn('On', '/storm pile on'), btn('Off', '/storm pile off')),
    row(btn('Start', '/storm'), off('/storm off'), el('span', { class: 'dmp-hint' }, 'Off melts the piles')),
  );

  // ---------------- Snowballs
  const sbTarget = text('username');
  const sbList = el('datalist', { id: 'dmp-users' });
  sbTarget.setAttribute('list', 'dmp-users');
  sbTarget.addEventListener('focus', () => {
    sbList.replaceChildren(...ctx.users().map((u) => el('option', { value: u })));
  });
  const sbCount = num(8, 1, 30);
  const sbQuiet = el('input', { type: 'checkbox' });
  const sbCmd = (who) => {
    const name = clean(who).replace(/^@/, '').split(' ')[0];
    if (!name) return null;
    return `/snowball @${name} ${sbCount.value || 8}${sbQuiet.checked ? ' quiet' : ''}`;
  };
  const sbMode = select([['on', 'On'], ['quiet', 'No sound'], ['off', 'Off']], ctx.snowballMode());
  sbMode.addEventListener('change', () => ctx.setSnowballMode(sbMode.value));
  const sbFight = el('span', { class: 'dmp-hint' });
  section('snowball', 'Snowballs',
    row(label('Fight'), btn('Start', '/snowball on'), btn('End', '/snowball off', 'dmp-off'), sbFight),
    row(sbTarget, sbList, sbCount, go('Throw', () => sbCmd(sbTarget.value))),
    row(el('label', { class: 'dmp-check' }, sbQuiet, 'No sound'), go('Everyone', () => sbCmd('everyone'), 'dmp-hot')),
    row(label('At me'), sbMode, el('span', { class: 'dmp-hint' }, 'only on this screen')),
  );

  // ---------------- Snow (classic)
  section('snow', 'Snow (classic)',
    row(btn('Light', '/snow low'), btn('Medium', '/snow medium'), btn('High', '/snow high'),
      btn('Blizzard', '/snow blizzard')),
    row(btn('Prime95', '/snow prime95', 'dmp-hot'), btn('Whiteout', '/snow whiteout', 'dmp-hot'),
      btn('Canada', '/snow canada', 'dmp-hot'), btn('Death', '/snow death', 'dmp-hot'), off('/snow off')),
  );

  // ---------------- Overlays
  const hbSecs = num(10, 1, 600);
  const banriMin = num(10, 1, 120);
  const banriRate = num(50, 0, 100);
  const spinType = select(SPINZAKU, 'n');
  const spinRev = el('input', { type: 'checkbox' });
  const pipUrl = el('input', {
    type: 'url', class: 'dmp-in', style: 'flex:1', required: true,
    placeholder: 'HTTPS video URL', pattern: 'https://.+', title: 'Direct HTTPS video URL',
  });
  section('overlays', 'Overlays',
    row(label('Multistream Drifter')),
    row(pipUrl,
      go('Play', () => pipUrl.reportValidity() ? '/pip ' + pipUrl.value : null),
      btn('Close', '/pip close', 'dmp-off')),
    row(label('Padoru'), btn('1', '/padoru 1'), btn('2', '/padoru 2'), btn('3', '/padoru 3'), off('/padoru off')),
    row(label('Orange'), ...[1, 2, 3, 4, 5].map((n) => btn(String(n), '/orange ' + n)), off('/orange off')),
    row(label('Wonderland'), btn('On', '/wonderland'), off('/wonderland off'),
      label('Idol'), btn('On', '/idol'), off('/idol off')),
    row(label('Loopy'), btn('On', '/loopy'), btn('Chaos', '/loopy chaos'),
      btn('Ego Death', '/loopy ego', 'dmp-hot'), off('/loopy off')),
    row(label('XP'), btn('On', '/xpmode'), off('/xpmode off')),
    row(label('Arcade'), btn('On', '/arcade_theme'), off('/arcade_theme off'),
      label('Geass'), btn('Go', '/geass')),
    row(label('Heartbeat'), hbSecs, el('span', { class: 'dmp-hint' }, 's'),
      go('Go', () => '/heartbeat ' + (hbSecs.value || 10)), off('/heartbeat off')),
    row(label('Banri'), banriMin, el('span', { class: 'dmp-hint' }, 'min'), banriRate,
      el('span', { class: 'dmp-hint' }, '%'),
      go('Go', () => `/banri ${banriMin.value || 10} ${banriRate.value || 50}`), off('/banri off')),
    row(label('Spinzaku'), spinType, el('label', { class: 'dmp-check' }, spinRev, 'Reverse'),
      go('Spin', () => '/spinzaku ' + (spinRev.checked ? 'r' : '') + spinType.value)),
  );

  // ---------------- Companion
  // Pick a model to spawn or remove her, or to send actions to just her.
  // "Everyone" sends actions to all companions that are out.
  const models = ctx.companionModels ? ctx.companionModels() : [];
  const who = select([['', 'Everyone'], ...models], '');
  const toWho = (rest) => ['/companion', who.value, rest].filter(Boolean).join(' ');
  const whoBtn = (text, rest, cls = '') =>
    el('button', { class: 'dmp-b ' + cls, on: { click: () => send(toWho(rest)) } }, text);
  section('companion', 'Companion',
    row(label('Who'), who, whoBtn('Spawn', ''), whoBtn('Off', 'off', 'dmp-off')),
    row(...COMPANION.map((a) => whoBtn(a, a))),
  );

  // ---------------- Interactive
  const erCount = num(5, 1, 15);
  const erSecs = num(10, 1, 20);
  const erOpts = num(4, 0, 10);
  const wheelSeed = text('seed', 70);
  const wheelChoices = text('a, b, c');
  const punchChar = select(ctx.punchCharacters());
  const punchId = text('counter id', 90);
  const punchSecs = num(60, 1, 60);
  const tl = text('TL note text');
  section('interactive', 'Interactive',
    row(label('Erabe'), erCount, erSecs, erOpts,
      go('Go', () => `/erabe ${erCount.value || 5} ${erSecs.value || 10} ${erOpts.value || 0}`), off('/erabe off')),
    row(el('span', { class: 'dmp-hint' }, 'count · seconds · poll options')),
    row(label('Wheel'), wheelSeed, wheelChoices),
    row(go('Spin', () => {
      const choices = clean(wheelChoices.value);
      if (!choices) return null;
      const seed = clean(wheelSeed.value).replace(/ /g, '_') || Math.random().toString(36).slice(2, 7);
      return `/wheel ${seed} ${choices}`;
    }), off('/wheel off')),
    row(label('Punch'), punchChar, punchId, punchSecs),
    row(go('Go', () => {
      const id = clean(punchId.value).replace(/ /g, '_');
      if (!id) return null;
      return `/punch ${punchChar.value} ${id} ${punchSecs.value || 60}`;
    }), off('/punch off')),
    row(tl, go('TL note', () => (clean(tl.value) ? '/tlnote ' + clean(tl.value) : null)), off('/tlnote off')),
    row(label('Presents'), btn('Go', '/presents'), btn('Update', '/presents update'), btn('Stop', '/presents stop', 'dmp-off')),
  );

  // ---------------- Sound
  const sbFile = text('file name', 110);
  section('sound', 'Soundboard',
    row(...SOUNDBOARD.map((f) => btn(f, '/soundboard ' + f))),
    row(sbFile, go('Play', () => (clean(sbFile.value) ? '/soundboard ' + clean(sbFile.value).split(' ')[0] : null)),
      off('/soundboard off')),
  );

  // ---------------- Polls
  const fvOpt = num(1, 1, 20);
  const fvAmt = num(10, -9999, 9999, 60);
  section('polls', 'Fake votes',
    row(label('Option'), fvOpt, label('Votes'), fvAmt,
      go('Add', () => `/fakevote ${fvOpt.value || 1} ${fvAmt.value || 0}`)),
    row(btn('Reset', '/fakevote reset', 'dmp-off'), el('span', { class: 'dmp-hint' }, 'on the active poll')),
  );

  // ---------------- Build
  const log = el('div', { class: 'dmp-log' }, 'Buttons send the command to chat.');
  const flash = (msg) => {
    log.textContent = 'Sent: ' + msg;
    log.classList.remove('dmp-pop');
    void log.offsetWidth;
    log.classList.add('dmp-pop');
  };

  const head = el('div', { class: 'dmp-head' },
    el('span', { class: 'dmp-title' }, 'Effects'),
    el('button', { class: 'dmp-b dmp-off', title: '/effects_stop', on: { click: () => send('/effects_stop') } }, 'Stop all'),
    el('button', { class: 'dmp-x', title: 'Close', on: { click: closePanel } }, '×'),
  );
  const body = el('div', { class: 'dmp-body' });
  for (const s of sections) {
    const box = el('div', { class: 'dmp-sec' + (collapsed.has(s.id) ? ' dmp-closed' : '') });
    const h = el('div', {
      class: 'dmp-sh',
      on: {
        click: () => {
          box.classList.toggle('dmp-closed');
          if (box.classList.contains('dmp-closed')) collapsed.add(s.id);
          else collapsed.delete(s.id);
          save({ collapsed: [...collapsed] });
        },
      },
    }, s.title);
    box.append(h, el('div', { class: 'dmp-sb' }, ...s.rows));
    body.append(box);
  }
  root = el('div', { class: 'dmp' }, styles(), head, body, log);
  document.body.append(root);

  // Position: remembered, kept on screen
  const place = (x, y) => {
    const w = root.offsetWidth;
    const hh = root.offsetHeight;
    x = Math.max(0, Math.min(window.innerWidth - w, x));
    y = Math.max(0, Math.min(window.innerHeight - Math.min(hh, 60), y));
    root.style.left = x + 'px';
    root.style.top = y + 'px';
    root.style.maxHeight = Math.max(160, window.innerHeight - y - 10) + 'px';
    return [x, y];
  };
  // Default: top right. A panel on the right half stays the same distance
  // from the right edge when the window changes size.
  let fromRight = saved.right ?? 16;
  let anchorRight = saved.x === undefined || saved.right !== undefined;
  const reflow = () => {
    const x = anchorRight ? window.innerWidth - root.offsetWidth - fromRight : root.offsetLeft;
    place(x, root.offsetTop);
  };
  root.style.top = (saved.y ?? 70) + 'px';
  root.style.left = (saved.x ?? 0) + 'px';
  reflow();
  onResize = reflow;
  window.addEventListener('resize', onResize);
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    const ox = e.clientX - root.offsetLeft;
    const oy = e.clientY - root.offsetTop;
    const move = (ev) => place(ev.clientX - ox, ev.clientY - oy);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const right = window.innerWidth - root.offsetLeft - root.offsetWidth;
      anchorRight = root.offsetLeft + root.offsetWidth / 2 > window.innerWidth / 2;
      fromRight = right;
      save(anchorRight
        ? { x: undefined, right, y: root.offsetTop }
        : { x: root.offsetLeft, right: undefined, y: root.offsetTop });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  // Enter in a text box presses that row's button
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    const b = e.target.closest('.dmp-row').querySelector('.dmp-go') ||
      e.target.closest('.dmp-row').nextElementSibling?.querySelector('.dmp-go');
    if (b) b.click();
  });

  const describe = () => {
    if (ctx.snowballFights) {
      sbFight.textContent = ctx.snowballFights() ? 'on: anyone can throw' : 'off: only mods can throw';
    }
    const st = ctx.stormState();
    if (!st || !st.active) {
      stormStatus.textContent = st ? 'Stopping (melting)' : 'Not running';
      return;
    }
    const wind = st.dir === 0 ? 'calm' : (st.dir < 0 ? 'left' : 'right') + ' · ' + st.strength;
    stormStatus.textContent = `Level ${st.intensity} · wind ${wind}` +
      (st.gusty ? ' · gusty' : '') + (st.pile ? '' : ' · piles off');
  };
  describe();
  timer = setInterval(describe, 1000);
}

function styles() {
  return el('style', {}, `
.dmp { position: fixed; z-index: 2147483000; width: 318px; max-height: calc(100vh - 20px);
  display: flex; flex-direction: column; background: rgba(16, 20, 28, 0.97); color: #dde3ea;
  border: 1px solid #3a4658; border-radius: 6px; box-shadow: 0 8px 30px rgba(0,0,0,.55);
  font: 12px/1.3 system-ui, sans-serif; user-select: none; }
.dmp * { box-sizing: border-box; }
.dmp-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: move;
  border-bottom: 1px solid #2b3545; background: #1b2230; border-radius: 6px 6px 0 0; }
.dmp-title { font-weight: 600; flex: 1; letter-spacing: .3px; }
.dmp-x { background: none; border: 0; color: #9aa7b8; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 2px; }
.dmp-x:hover { color: #fff; }
.dmp-body { overflow-y: auto; padding: 2px 0; }
.dmp-sec { border-bottom: 1px solid #222b38; }
.dmp-sh { padding: 6px 10px; font-weight: 600; cursor: pointer; color: #b9c8db; }
.dmp-sh::before { content: '▾ '; color: #6b7a8f; }
.dmp-closed .dmp-sh::before { content: '▸ '; }
.dmp-closed .dmp-sb { display: none; }
.dmp-sb { padding: 0 10px 8px; }
.dmp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 4px; }
.dmp-l { color: #8796aa; min-width: 0; margin-right: 2px; }
.dmp-l:not(:first-child) { margin-left: 6px; }
.dmp-b { padding: 3px 7px; background: #263241; color: #dde3ea; border: 1px solid #3b4b5e;
  border-radius: 3px; cursor: pointer; font: inherit; }
.dmp-b:hover { background: #33465c; }
.dmp-b:active { transform: translateY(1px); }
.dmp-go { background: #1f4a6e; border-color: #2c6590; }
.dmp-go:hover { background: #28618f; }
.dmp-hot { border-color: #7d4a2a; color: #ffcfae; }
.dmp-off { background: #4a2328; border-color: #6e333a; color: #ffd6d9; }
.dmp-off:hover { background: #63303a; }
.dmp-in { background: #0e1218; color: #e8edf2; border: 1px solid #3a4658; border-radius: 3px;
  padding: 3px 5px; font: inherit; min-width: 0; user-select: text; }
.dmp-range { flex: 1; min-width: 80px; }
.dmp-val { width: 20px; text-align: right; }
.dmp-check { display: inline-flex; align-items: center; gap: 3px; color: #b5c0cd; cursor: pointer; }
.dmp-hint { color: #6f7d90; font-size: 11px; }
.dmp-status { color: #9fd3ff; font-size: 11px; margin-top: 2px; }
.dmp-log { padding: 5px 10px; border-top: 1px solid #2b3545; color: #8796aa; font-size: 11px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dmp-pop { animation: dmp-pop .6s ease-out; }
@keyframes dmp-pop { from { color: #fff; } to { color: #8796aa; } }
`);
}
