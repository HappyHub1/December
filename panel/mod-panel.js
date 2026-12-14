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

let panel = null;

export function toggleModPanel(ctx) {
  if (!panel) panel = openPanel(ctx);
  else if (panel.minimized) panel.setMinimized(false);
  else panel.close();
  return !!panel;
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
  const saved = load();
  const collapsed = new Set(saved.collapsed || ['interactive', 'sound', 'polls']);
  // Keep channel-wide switches tucked away, including for existing mods.
  if (!saved.channelExpanded) collapsed.add('channel');

  const send = (msg) => {
    ctx.send(msg);
    flash(msg);
  };
  const btn = (label, cmd, cls = '') =>
    el('button', { class: 'dmp-b ' + cls, title: cmd, on: { click: () => send(cmd) } }, label);
  const off = (cmd) => btn('Off', cmd, 'dmp-off');
  const row = (...kids) => el('div', { class: 'dmp-row' }, ...kids);
  const label = (t) => el('span', { class: 'dmp-l' }, t);
  const num = (title, value, min, max, width = 50) =>
    el('input', { type: 'number', title, value, min, max, class: 'dmp-in', style: `width:${width}px` });
  const text = (placeholder, width) =>
    el('input', { type: 'text', placeholder, class: 'dmp-in', style: width ? `width:${width}px` : 'flex:1' });
  const select = (title, options, value) => {
    const s = el('select', { title, class: 'dmp-in' });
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
  const stormLevel = el('input', { type: 'range', title: 'Storm level', min: 1, max: 30, value: 4, class: 'dmp-range' });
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
  const sbCount = num('Number of snowballs', 8, 1, 30);
  const sbQuiet = el('input', { type: 'checkbox' });
  const sbCmd = (who) => {
    const name = clean(who).replace(/^@/, '').split(' ')[0];
    if (!name) return null;
    return `/snowball @${name} ${sbCount.value || 8}${sbQuiet.checked ? ' quiet' : ''}`;
  };
  const sbMode = select('Snowballs aimed at me', [['on', 'On'], ['quiet', 'No sound'], ['off', 'Off']], ctx.snowballMode());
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
      btn('Blizzard', '/snow blizzard'), off('/snow off')),
    row(btn('Prime95', '/snow prime95', 'dmp-hot'), btn('Whiteout', '/snow whiteout', 'dmp-hot'),
      btn('Canada', '/snow canada', 'dmp-hot'), btn('Death', '/snow death', 'dmp-hot')),
  );

  // ---------------- Overlays
  const hbSecs = num('Heartbeat duration in seconds', 10, 1, 600);
  const banriMin = num('Banri duration in minutes', 10, 1, 120);
  const banriRate = num('Chance of appearing on each visit (%)', 50, 0, 100);
  const spinType = select('Spin speed', SPINZAKU, 'n');
  const spinRev = el('input', { type: 'checkbox' });
  const spinSpeed = () => (spinRev.checked ? 'r' : '') + spinType.value;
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
    row(label('Spinzaku'), spinType, el('label', { class: 'dmp-check' }, spinRev, 'Reverse')),
    row(label(''), go('Bounce', () => spinSpeed() === 'n' ? '/spinzaku' : '/spinzaku ' + spinSpeed()),
      go('Straight', () => '/spinzaku straight ' + spinSpeed()), off('/spinzaku off')),
  );

  // ---------------- Companion
  // Pick a model to spawn or remove her, or to send actions to just her.
  // "Everyone" sends actions to all companions that are out.
  const models = ctx.companionModels ? ctx.companionModels() : [];
  const who = select('Companion', [['', 'Everyone'], ...models, ['custom', 'Custom']], '');
  const modelUrl = el('input', {
    type: 'url', class: 'dmp-in', style: 'flex:1', required: true,
    placeholder: 'https://…/model.vrm', title: 'Public HTTPS link to a VRM model',
    autocomplete: 'off', spellcheck: false,
  });
  modelUrl.oninput = () => modelUrl.setCustomValidity('');
  const loadModel = () => {
    if (!modelUrl.reportValidity()) return;
    const url = new URL(modelUrl.value);
    if (url.protocol !== 'https:' || url.username || url.password) {
      modelUrl.setCustomValidity('Use a public HTTPS model link without login details.');
      modelUrl.reportValidity();
      return;
    }
    who.value = 'custom';
    return '/companion load ' + url.href;
  };
  const toWho = (rest) => ['/companion', who.value, rest].filter(Boolean).join(' ');
  const whoBtn = (text, rest, cls = '') =>
    el('button', { class: 'dmp-b ' + cls, on: { click: () => send(toWho(rest)) } }, text);
  section('companion', 'Companion',
    row(label('Who'), who, whoBtn('Spawn', ''), whoBtn('Off', 'off', 'dmp-off')),
    row(modelUrl, go('Load VRM', loadModel)),
    row(el('span', { class: 'dmp-hint' }, 'Shares the link with the channel and replaces Custom.')),
    row(...COMPANION.map((a) => whoBtn(a, a))),
  );

  // ---------------- Interactive
  const erCount = num('Erabe count', 5, 1, 15);
  const erSecs = num('Erabe duration in seconds', 10, 1, 20);
  const erOpts = num('Number of poll options', 4, 0, 10);
  const wheelSeed = text('seed', 70);
  const wheelChoices = text('a, b, c');
  const punchChar = select('Punch character', ctx.punchCharacters());
  const punchId = text('counter id', 90);
  const punchSecs = num('Punch duration in seconds', 60, 1, 60);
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
  const fvOpt = num('Poll option number', 1, 1, 20);
  const fvAmt = num('Votes to add or subtract', 10, -9999, 9999, 72);
  section('polls', 'Fake votes',
    row(label('Option'), fvOpt, label('Votes'), fvAmt,
      go('Add', () => `/fakevote ${fvOpt.value || 1} ${fvAmt.value || 0}`)),
    row(btn('Reset', '/fakevote reset', 'dmp-off'), el('span', { class: 'dmp-hint' }, 'on the active poll')),
  );

  section('channel', 'Channel effects',
    row(btn('Enable', '/effects_enable'), btn('Disable', '/effects_disable', 'dmp-off'),
      el('span', { class: 'dmp-hint' }, 'For everyone')),
  );

  // ---------------- Build
  const log = el('div', { class: 'dmp-log', role: 'status' }, 'Buttons send commands to chat.');
  const flash = (msg) => {
    log.textContent = 'Sent: ' + msg;
    log.classList.remove('dmp-pop');
    void log.offsetWidth;
    log.classList.add('dmp-pop');
  };

  const minimize = el('button', {
    class: 'dmp-window dmp-min', title: 'Minimize panel', 'aria-label': 'Minimize panel',
    'aria-expanded': 'true', 'aria-controls': 'dmp-controls',
    on: { click: () => setMinimized(!minimized) },
  });
  const head = el('div', { class: 'dmp-head' },
    el('span', { class: 'dmp-title' }, 'Effects'),
    btn('Stop all', '/effects_stop', 'dmp-off'),
    minimize,
    el('button', {
      class: 'dmp-window dmp-x', title: 'Close panel', 'aria-label': 'Close panel',
      on: { click: close },
    }),
  );
  const body = el('div', { class: 'dmp-body', id: 'dmp-controls' });
  for (const s of sections) {
    const box = el('div', { class: 'dmp-sec dmp-' + s.id });
    const h = el('button', {
      class: 'dmp-sh', 'aria-expanded': String(!collapsed.has(s.id)),
      on: {
        click: () => {
          if (!collapsed.delete(s.id)) collapsed.add(s.id);
          h.setAttribute('aria-expanded', String(!collapsed.has(s.id)));
          save({ collapsed: [...collapsed], channelExpanded: !collapsed.has('channel') });
        },
      },
    }, s.title);
    box.append(h, el('div', { class: 'dmp-sb' }, ...s.rows));
    body.append(box);
  }
  const root = el('aside', { class: 'dmp', 'aria-label': 'Mod panel' }, styles(), head, body, log);
  document.body.append(root);

  // Keep the title bar reachable, with room for controls when restored.
  let minimized = false;
  const place = (x, y) => {
    const minHeight = minimized ? head.offsetHeight + 2 : 220;
    x = Math.max(0, Math.min(window.innerWidth - root.offsetWidth, x));
    y = Math.max(0, Math.min(window.innerHeight - minHeight - 8, y));
    root.style.left = x + 'px';
    root.style.top = y + 'px';
    root.style.maxHeight = (window.innerHeight - y - 8) + 'px';
  };
  // Default: top right. A panel on the right half stays the same distance
  // from the right edge when the window changes size.
  let position = saved;
  let top = saved.y ?? 70;
  const reflow = () => {
    const space = window.innerWidth - root.offsetWidth;
    const right = position.right ?? Math.min(16, space / 2);
    place(position.x ?? (space - right), top);
  };
  reflow();
  window.addEventListener('resize', reflow);

  let drag;
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || e.target.closest('button')) return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX - root.offsetLeft, y: e.clientY - root.offsetTop };
  });
  head.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) place(e.clientX - drag.x, e.clientY - drag.y);
  });
  head.addEventListener('lostpointercapture', (e) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    const right = window.innerWidth - root.offsetLeft - root.offsetWidth;
    position = right < root.offsetLeft ? { right, x: undefined } : { x: root.offsetLeft, right: undefined };
    top = root.offsetTop;
    save({ ...position, y: top });
  });

  // Enter in a text box presses that row's button
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.repeat || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
    const b = e.target.closest('.dmp-row').querySelector('.dmp-go') ||
      e.target.closest('.dmp-row').nextElementSibling?.querySelector('.dmp-go');
    if (b) b.click();
  });

  const describe = () => {
    if (sbMode.value !== ctx.snowballMode()) sbMode.value = ctx.snowballMode();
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
  let timer = setInterval(describe, 1000);
  function setMinimized(value) {
    minimized = value;
    root.classList.toggle('dmp-minimized', value);
    minimize.title = value ? 'Restore panel' : 'Minimize panel';
    minimize.setAttribute('aria-label', minimize.title);
    minimize.setAttribute('aria-expanded', String(!value));
    clearInterval(timer);
    if (!value) {
      describe();
      timer = setInterval(describe, 1000);
    }
    reflow();
  }

  function close() {
    clearInterval(timer);
    window.removeEventListener('resize', reflow);
    root.remove();
    panel = null;
    ctx.onClose?.();
  }

  return { close, setMinimized, get minimized() { return minimized; } };
}

function styles() {
  return el('style', {}, `
.dmp {
  position: fixed; z-index: 2147483000; width: min(360px, 100vw - 12px);
  display: flex; flex-direction: column; overflow: hidden;
  background: #111722fa; color: #e5ebf4; border: 1px solid #41516a; border-radius: 10px;
  box-shadow: 0 10px 36px #0007, 0 2px 6px #0004;
  font: 13px/1.3 system-ui, sans-serif; user-select: none; color-scheme: dark;
}
.dmp, .dmp * { box-sizing: border-box; }
.dmp button { cursor: pointer; font: inherit; }
.dmp :focus-visible { outline: 2px solid #8bceff; outline-offset: 1px; }
.dmp-head {
  display: flex; flex: none; align-items: center; gap: 3px; padding: 7px 8px 7px 12px;
  background: #1e293b; border-bottom: 1px solid #344156; touch-action: none; cursor: grab;
}
.dmp-head:active { cursor: grabbing; }
.dmp-title { flex: 1; display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 650; }
.dmp-title::before {
  content: ''; width: 10px; height: 15px;
  background: radial-gradient(circle, #95a6be 1px, transparent 1.4px) 0 0 / 5px 5px;
}
.dmp-head .dmp-off { margin-right: 8px; }
.dmp-window {
  display: grid; place-items: center; width: 32px; height: 32px; padding: 0;
  color: #c6d3e5; background: transparent; border: none; border-radius: 6px;
}
.dmp-window:hover { background: #ffffff1a; color: white; }
.dmp-x:hover { background: #a9394c; }
.dmp-window::before, .dmp-x::after {
  content: ''; grid-area: 1 / 1; width: 14px; height: 2px; background: currentColor; border-radius: 1px;
}
.dmp-x::before { transform: rotate(45deg); width: 17px; }
.dmp-x::after { transform: rotate(-45deg); width: 17px; }
.dmp-minimized { width: min(254px, 100vw - 12px); }
.dmp-minimized .dmp-min::before {
  height: 12px; background: none; border: 2px solid currentColor; border-radius: 2px;
}
.dmp-minimized .dmp-body, .dmp-minimized .dmp-log { display: none; }
.dmp-body {
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
  scrollbar-color: #485b75 transparent;
}
.dmp-sec + .dmp-sec { border-top: 1px solid #293445; }
.dmp .dmp-sh {
  display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 14px;
  border: 0; font-weight: 650; background: none; color: #d7e4f7; outline-offset: -3px;
}
.dmp-sh:hover { background: #ffffff09; color: white; }
.dmp-sh::before {
  content: ''; width: 7px; height: 7px; border: solid #8fc5fa; border-width: 0 2px 2px 0;
  transform: translateY(-2px) rotate(45deg);
}
.dmp-sh[aria-expanded=false]::before { transform: rotate(-45deg); border-color: #93a6c1; }
.dmp-sh[aria-expanded=false] + .dmp-sb { display: none; }
.dmp-sb { display: grid; gap: 6px; padding: 2px 12px 12px; }
.dmp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
.dmp-l { color: #b0bfd3; margin-right: 2px; }
.dmp-l:not(:first-child) { margin-left: 7px; }
.dmp-storm .dmp-l:first-child { min-width: 54px; }
.dmp-overlays .dmp-l:first-child { min-width: 76px; }
.dmp-b, .dmp-in { min-height: 30px; border-radius: 5px; }
.dmp-b {
  padding: 4px 8px; min-width: 30px; background: #263345; color: #e5edf9; border: 1px solid #3d5068;
  transition: background-color .12s, border-color .12s;
}
.dmp-b:hover { background: #354962; border-color: #6181a7; }
.dmp-b:active { transform: translateY(1px); }
.dmp-go { background: #1b4c74; border-color: #3073a8; color: #f1f9ff; }
.dmp-go:hover { background: #236295; border-color: #569bd3; }
.dmp-hot { border-color: #8a5b3c; color: #ffd0a4; background: #392c28; }
.dmp-hot:hover { background: #563828; border-color: #bb7b49; }
.dmp-off { background: #43252f; border-color: #81414f; color: #ffc4ce; }
.dmp-off:hover { background: #67303f; border-color: #b45c6f; }
.dmp-in {
  background: #0d121b; color: #e8edf2; border: 1px solid #40506a; padding: 4px 6px;
  font: inherit; min-width: 0; max-width: 100%; user-select: text;
}
.dmp-in::placeholder { color: #93a1b5; }
.dmp-in[type=number] { padding-right: 2px; }
.dmp input.dmp-range { width: auto; flex: 1; min-width: 80px; accent-color: #84c5ff; }
.dmp-val { width: 20px; text-align: center; font-variant-numeric: tabular-nums; }
.dmp .dmp-check {
  display: inline-flex; align-items: center; gap: 6px; min-height: 30px; margin: 0;
  color: #c1cde0; cursor: pointer; font-weight: normal;
}
.dmp-check input[type=checkbox] { margin: 0; width: 15px; height: 15px; accent-color: #84c5ff; }
.dmp-hint, .dmp-status, .dmp-log { color: #9caec5; font-size: 12px; }
.dmp-status { color: #a6d6ff; }
.dmp-log {
  flex: none; padding: 8px 12px; border-top: 1px solid #2f3d52; background: #182130;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dmp-pop { animation: dmp-pop .6s ease-out; }
@keyframes dmp-pop { from { color: #fff; } }
@media (max-width: 360px) {
  .dmp-sb { padding-inline: 8px; }
  .dmp-b { padding-inline: 6px; }
  .dmp-row .dmp-l:first-child { min-width: 0; }
}
`);
}
