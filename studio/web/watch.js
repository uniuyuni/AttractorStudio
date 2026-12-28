// AttractorStudio GUI, part 4: watching several projects. How a project looks (colour, icon, pin), what waits for the
// person, what is running, the sidebar and the overview page. Uses the helpers of app.js and panels.js. No innerHTML.
'use strict';

// ---- models and money, in words ----

/** "claude-opus-5-6" -> "Opus 5.6": short enough for a chip; the full id goes into the title. */
function modelName(id) {
  if (!id) return '';
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? '.' + c[3] : ''}`;
  return id.split('-').map((w, i) => (w === 'gpt' ? 'GPT' : w[0] ? w[0].toUpperCase() + w.slice(1) : w) + (i === 0 && w === 'gpt' ? '-' : ' ')).join('').trim();
}
const EFFORT_JA = { low: '低', medium: '中', high: '高', xhigh: 'かなり高', max: '最大' };
/** The effort a role was given, after its model's name. Nothing when the model's own default is used. */
const effortNote = (e) => (e ? `・考える深さ ${EFFORT_JA[e]}` : '');
const modelChip = (id) => (id ? h('span', { class: 'model', title: id }, modelName(id)) : null);

/** What a confirm button says about money: a subscription is not charged, so it must not say that it is. */
const payAsk = (pay, usdCap, what) => pay === 'subscription' ? `サブスクの枠で${what}（最大 $${usdCap} 相当）` : pay === 'mixed' ? `最大 $${usdCap} まで${what}（サブスクと API 利用分）` : `API 利用分で最大 $${usdCap} まで${what}`;
const payNote = (pay) => pay === 'subscription' ? 'サブスクの枠を使います（請求はありません。金額は API ならいくらかの目安です）。' : pay === 'mixed' ? 'モデルによって、サブスクの枠と API 利用分の両方を使います。' : 'API 利用分で課金されます。';

// ---- the look of a project ----

const LOOK_COLORS = { blue: '青', teal: '青緑', green: '緑', yellow: '黄', orange: 'オレンジ', red: '赤', pink: 'ピンク', purple: '紫', gray: 'グレー' };
/** The icons to pick from, by theme. A person can also type any other one. */
const LOOK_ICONS = {
  '機器': '📱 🖥️ 💻 ⌨️ 🖱️ 🖨️ 📷 📹 📺 📻 🎧 🎙️ 🔋 🔌 💡 🔦 💾 💿 📡 ⌚ 🕹️ 🤖',
  '道具': '🛠️ 🔧 🔨 🪛 ⚙️ 🧰 🧲 🪚 ✂️ 📏 📐 🔬 🔭 🧪 🧬 🔑 🔒 🛡️ 🧭 ⚖️ 🧹 🪣',
  '文書': '📝 📄 📚 📖 📓 📰 🗂️ 📁 📋 📌 📎 🔖 🗒️ 🗃️ ✏️ 🖋️ 🖍️ 📅 ✉️ 📮 🏷️ 📦',
  '数と通信': '📊 📈 📉 🧮 💹 💰 💳 🪙 🧾 🔍 🌐 🔗 💬 📣 🔔 📞 🛰️ 🗳️ 🛒 🏦 📬 ⏱️',
  '作る・遊ぶ': '🎨 🖼️ 🎬 🎵 🎹 🎸 🥁 🎤 🎮 🎲 🧩 ♟️ 🃏 🎯 🧵 🧶 🪡 🏆 🎁 🎈 🎭 🪄',
  '生き物': '🐶 🐱 🐰 🦊 🐻 🐼 🐨 🦁 🐸 🐵 🐧 🐦 🦉 🦋 🐝 🐢 🐙 🐬 🐳 🦈 🦖 🐉',
  '自然': '🌱 🌳 🌵 🌸 🌻 🍀 🍁 🍄 🌍 🌙 ☀️ ⭐ ⚡ 🔥 💧 🌊 ❄️ 🌈 ☁️ ⛰️ 🏝️ 🪐',
  '食べ物': '🍎 🍊 🍋 🍇 🍓 🍑 🥑 🥕 🌽 🍞 🧀 🍙 🍣 🍜 🍕 🍔 🍰 🍩 🍫 ☕ 🍵 🍺',
  '乗り物と場所': '🚀 ✈️ 🚁 🚗 🚕 🚌 🚲 🛵 🚂 🚢 ⛵ ⚓ 🚦 🗺️ 🏠 🏢 🏭 🏥 🏫 🏰 ⛺ 🌉',
  'しるし': '❤️ 💙 💚 💛 💜 🖤 💎 👑 ✨ 🎉 ✅ ❗ ❓ ♻️ 🔴 🟠 🟡 🟢 🔵 🟣 🔷 🔶',
};
const hashOf = (t) => { let n = 0; for (const c of t) n = (n * 31 + c.codePointAt(0)) >>> 0; return n; };
/** Without a setting, projects still differ: the colour follows from the name, the icon is the first letter shown. */
const colorOf = (p) => (p.look && p.look.color) || Object.keys(LOOK_COLORS)[hashOf(p.name) % 8];
const iconOf = (p) => (p.look && p.look.icon) || [...titleOf(p)][0].toUpperCase();
const tile = (p, cls = '') => h('span', { class: `tile c-${colorOf(p)} ${cls}`, 'aria-hidden': 'true' }, iconOf(p));

async function setLook(name, change, quiet = false) {
  await api('POST', '/api/project-look', { project: name, ...change }, quiet);
  await renderSide();
}
const pinned = (p) => !!(p.look && p.look.pinned);
function pinButton(p, small = false) {
  const on = pinned(p);
  return h('button', { class: 'quiet pin' + (on ? ' on' : ''), 'aria-pressed': String(on), title: on ? 'ピン留めを外す' : '一覧の上にピン留めする', 'aria-label': on ? 'ピン留めを外す' : 'ピン留めする', onclick: async (e) => { e.preventDefault(); await setLook(p.name, { pinned: !on }); render(); } }, icon('pin'), small ? null : on ? '固定中' : '固定');
}

let lookOpen = null;
function lookEditor(p) {
  const msg = h('span', { class: 'small' });
  const set = (change) => async () => { try { await setLook(p.name, change); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const own = h('input', { type: 'text', class: 'narrow', maxlength: '16', placeholder: '1文字', value: '', 'aria-label': 'アイコンにする絵文字か文字' });
  own.addEventListener('keydown', (e) => { if (e.key === 'Enter') set({ icon: own.value.trim() })(); });
  const look = p.look || {};
  const list = h('div', { class: 'icon-list', 'data-scroll': 'icons', tabindex: '0', role: 'group', 'aria-label': 'アイコンの一覧' }, Object.entries(LOOK_ICONS).map(([theme, icons]) => h('div', { class: 'icon-group' }, h('span', { class: 'small muted' }, theme),
    h('div', { class: 'icons' }, icons.split(' ').map((i) => h('button', { class: 'quiet icon-pick', 'aria-pressed': String(look.icon === i), onclick: set({ icon: i }) }, i))))));
  return h('div', { class: 'look' },
    h('div', { class: 'row spread' }, h('h2', { class: 'flat' }, '色とアイコン'), h('button', { class: 'quiet', onclick: () => { lookOpen = null; render(); } }, '閉じる')),
    h('h3', {}, '色'),
    h('div', { class: 'row swatches' }, Object.entries(LOOK_COLORS).map(([c, ja]) => h('button', { class: `swatch c-${c}`, title: ja, 'aria-label': ja, 'aria-pressed': String(look.color === c), onclick: set({ color: c }) }, look.color === c ? icon('check') : ''))),
    h('h3', {}, 'アイコン'),
    list,
    h('div', { class: 'row' }, h('span', { class: 'small' }, '一覧にないもの'), own, h('button', { class: 'quiet', onclick: () => set({ icon: own.value.trim() })() }, 'この文字にする')),
    h('div', { class: 'row' }, look.color || look.icon ? h('button', { class: 'quiet', onclick: set({ color: null, icon: null }) }, '元に戻す') : null, msg));
}

// ---- what waits for the person ----

const ATTENTION = { question: ['質問に答える', 'you'], draft: ['草案を見る', 'you'], history: ['要約を見る', 'you'], stopped: ['続け方を見る', 'stop'], done: ['結果を見る', 'ok'] };
const WAIT_WORD = { question: '答え待ち', draft: '草案あり', history: '要約あり' };
const attentionHref = (p, a) => a.run ? `#/r/${enc(p.name)}/${enc(a.run)}` : a.kind === 'history' ? `#/p/${enc(p.name)}/settings` : `#/p/${enc(p.name)}`;
/** One thing that waits for the person: which project, what it is, and the button that leads there. */
function attentionRow(p, a, withProject = true, first = false) {
  const [go, tone] = ATTENTION[a.kind];
  const sit = p.runs.find((r) => r.id === a.run)?.situation || { tone, word: WAIT_WORD[a.kind] };
  return h('div', { class: 'line-row' }, withProject ? tile(p) : null,
    h('div', { class: 'grow' }, h('div', { class: 'row tight' }, withProject ? h('a', { class: 'plain-link', href: attentionHref(p, a) }, h('b', {}, titleOf(p))) : null, stateWord(sit), sit.since ? h('span', { class: 'small muted' }, ago(sit.since)) : null), h('div', { class: 'muted' }, a.run && sit.title ? sit.title : a.title)),
    a.dismissable ? h('button', { class: 'quiet', onclick: async () => { await setLook(p.name, { seen: a.run }); render(); } }, '確認済みにする') : null,
    h('a', { href: attentionHref(p, a), class: first ? 'primary' : 'button' }, go));
}

/** What came of the last press of "go on": it stays on the page until the next one. */
function pressCard(name, p) {
  if (!p) return null;
  const at = new Date(p.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  if (p.phase === 'working' || p.phase === 'starting') return null; // the top of the page says so
  const ran = p.ranMs < 90_000 ? `${Math.round(p.ranMs / 1000)}秒` : `${Math.round(p.ranMs / 60_000)}分`;
  const [title, text] = {
    refused: [`${at} の再開は、できませんでした`, p.refused],
    ended: [`${at} に再開しましたが、${ran}動いて止まりました`, 'いまは動いていません。続けるときは、上のボタンを押してください。'],
    'never-started': [`${at} の再開は、始まる前に止まりました`, `いまは動いていません。${p.reason ? `理由: ${p.reason}` : '「くわしい記録」の「進行役のログ」の最後に手がかりがあります。'}`],
  }[p.phase];
  return h('div', { class: 'press', role: 'status' }, h('b', {}, title), h('p', {}, text, p.other ? [' ', h('a', { href: `#/r/${enc(name)}/${enc(p.other)}` }, 'その実行を開く')] : null));
}
/** Who is at work: the role, its model, for how long, and when it last moved. */
function roleLines(r) {
  if (r.wait) return h('p', { class: 'small muted' }, `${resetText(r.wait.until)} ごろに自動で続けます`);
  if (!r.active.length) return h('p', { class: 'small muted' }, '閉じ込めの確認や、前の結果の判定をしています');
  return h('ul', { class: 'role-lines' }, r.active.map((a) => {
    const quiet = (Date.now() - a.lastAt) / 60000;
    return h('li', {}, h('b', {}, seatName(a)), modelChip(a.model), h('span', { class: 'muted' }, a.checking ? '閉じ込めの確認中' : `最後の動き ${ago(a.lastAt)}`),
      quiet > 10 ? h('span', { class: 'warn' }, `${Math.round(quiet)}分 動きがありません`) : null);
  }));
}

/** A run at work, in the same words as its own page. */
function runningRow(p, r) {
  return h('a', { class: 'line-row', href: `#/r/${enc(p.name)}/${enc(r.id)}` }, tile(p),
    h('div', { class: 'grow' }, h('div', { class: 'row tight' }, h('b', {}, titleOf(p)), stateWord(r.situation), r.situation.since ? h('span', { class: 'small muted' }, `${mins(Date.now() - r.situation.since)}経過`) : null),
      h('div', { class: 'muted' }, r.situation.title, p.now ? `：${p.now}` : '')),
    h('div', { class: 'row-facts' }, passes(r.passHistory, r.criteria), costBar(r.costUsd, r.maxCostUsd)), icon('chevron', 'faint'));
}

const atWork = (r) => r.situation.tone === 'work';
const lastAt = (r) => r.situation.since || r.lastActivity;
function projectRow(p) {
  const r = p.runs[0];
  return h('div', { class: 'line-row one' }, tile(p),
    h('a', { class: 'grow plain-link', href: `#/p/${enc(p.name)}` }, h('b', {}, titleOf(p)), p.managed ? null : h('span', { class: 'small muted' }, ' コマンドで実行した記録')),
    r ? stateWord(r.situation) : h('span', { class: 'small muted' }, '実行なし'), h('span', { class: 'small muted when' }, r ? ago(lastAt(r)) : ''), pinButton(p, true));
}

async function projectsView(show) {
  const { projects } = await api('GET', '/api/projects');
  const waiting = projects.flatMap((p) => p.attention.map((a) => ({ p, a })));
  const order = { question: 0, draft: 1, history: 2, stopped: 3, done: 4 };
  waiting.sort((x, y) => order[x.a.kind] - order[y.a.kind]);
  const going = projects.flatMap((p) => p.runs.filter(atWork).filter((r, _i, l) => l.length === 1 || r.situation.word !== '修正中').map((r) => runningRow(p, r))); // a review's fixes show as the run of the group at work
  const all = [...projects.filter(pinned), ...projects.filter((p) => !pinned(p))];
  const list = (title, rows) => (rows.length ? h('section', {}, h('h2', {}, title, h('span', { class: 'count' }, String(rows.length))), h('div', { class: 'lines' }, rows)) : null);
  // One sentence first: does anything need the person, and is anything at work?
  const say = !projects.length ? 'まだプロジェクトがありません' : waiting.length ? `あなたを待っているものが ${waiting.length} 件あります` : going.length ? 'すべて順調に動いています' : '動いているものはありません';
  show(h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, say),
      h('p', { class: 'next' }, !projects.length ? '作りたいものを書いて始めるか、手元のフォルダを取り込んでください。' : waiting.length ? 'いちばん上から見ていけば大丈夫です。' : going.length ? 'いま、あなたがすることはありません。' : '続きは、プロジェクトを開いて「実行する」から始められます。')), h('div', { class: 'row' }, notifyButton(), h('a', { class: projects.length ? 'button' : 'primary', href: '#/new' }, icon('plus'), '新しいプロジェクト'))),
    list('あなたの番', waiting.map(({ p, a }, i) => attentionRow(p, a, true, i === 0))), list('動いている', going), list('すべてのプロジェクト', all.map(projectRow)));
  return going.length ? 5000 : 10000;
}

// ---- telling the person when the page is not in front ----

const NOTIFY_KEY = 'studio.notify';
const canNotify = () => 'Notification' in window && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) === 'on';
function notifyButton() {
  if (!('Notification' in window)) return null;
  if (Notification.permission === 'denied') return h('span', { class: 'small muted' }, '通知はブラウザの設定で止められています');
  const on = canNotify();
  return h('button', { class: 'quiet', 'aria-pressed': String(on), title: '質問・停止・完了のときに、Mac の通知で知らせます（このページを開いている間）', onclick: async () => {
    if (on) localStorage.setItem(NOTIFY_KEY, 'off');
    else if (await Notification.requestPermission() === 'granted') localStorage.setItem(NOTIFY_KEY, 'on');
    render();
  } }, icon('bell'), on ? '通知オン' : '通知オフ');
}
/** What was already waiting at the last look; null until the first look, so opening the page announces nothing. */
let toldKeys = null;
function announce(projects) {
  const all = projects.flatMap((p) => p.attention.map((a) => ({ p, a, key: `${p.name}|${a.kind}|${a.run || ''}` })));
  if (toldKeys && canNotify()) for (const { p, a, key } of all) {
    if (toldKeys.has(key)) continue;
    const n = new Notification(titleOf(p), { body: a.title, tag: key });
    n.onclick = () => { window.focus(); location.hash = attentionHref(p, a); n.close(); };
  }
  toldKeys = new Set(all.map((x) => x.key));
  const going = projects.some((p) => p.runs.some(atWork));
  document.title = `${all.length ? `(${all.length}) ` : ''}${going ? '● ' : ''}AttractorStudio`;
}

// ---- the project sidebar (open or closed, remembered; on a narrow window it floats and closes after a choice) ----

const SIDE_KEY = 'studio.side';
const narrow = () => window.innerWidth < 900;
function setSide(open, remember = true) {
  if (remember) localStorage.setItem(SIDE_KEY, open ? 'open' : 'closed');
  document.body.classList.toggle('side-closed', !open);
  document.getElementById('side-toggle').setAttribute('aria-expanded', String(open));
}
const titleOf = (p) => (p.project && p.project.title) || p.name;
/** What matters when switching: the run at work, else what waits for the person, else how the newest run stands. */
function sideState(p) {
  const r = p.runs.find(atWork);
  if (r) return { ...r.situation, detail: r.active.length > 1 ? `${teamName(r.active)}が作業中` : r.active.length ? seatName(r.active[0]) : '' };
  if (p.define === 'running') return { tone: 'work', word: '草案を作成中' };
  const ask = p.attention.find((a) => WAIT_WORD[a.kind]);
  if (ask) return { tone: 'you', word: WAIT_WORD[ask.kind] };
  return p.runs[0]?.situation || { tone: 'idle', word: '実行なし' };
}
let lastProjects = [];
const nameShown = (name) => { const p = lastProjects.find((x) => x.name === name); return p ? titleOf(p) : name; };
/** Shows at once where a press leads, before anything is fetched. */
function markSide() {
  const m = location.hash.match(/^#\/(?:p|r)\/([^/]+)/);
  const here = m ? `#/p/${m[1]}` : location.hash || '#/';
  for (const a of document.querySelectorAll('#side a')) a.classList.toggle('cur', !a.classList.contains('brand') && !a.classList.contains('icon-button') && a.getAttribute('href') === here);
}
async function renderSide() {
  const side = document.getElementById('side');
  let list;
  try { list = (await api('GET', '/api/projects')).projects; } catch { return; }
  lastProjects = list;
  announce(list);
  const m = location.hash.match(/^#\/(?:p|r)\/([^/]+)/);
  const current = m ? decodeURIComponent(m[1]) : null;
  list.sort((a, b) => titleOf(a).localeCompare(titleOf(b), 'ja'));
  const row = (p) => {
    const s = sideState(p);
    return h('a', { href: `#/p/${enc(p.name)}`, class: p.name === current ? 'cur' : null, title: p.workdir },
      tile(p), h('span', { class: 'side-name' }, titleOf(p), h('span', { class: 'side-sub' }, stateWord(s), s.detail || null)));
  };
  const pins = list.filter(pinned); const rest = list.filter((p) => !pinned(p));
  const place = side.scrollTop;
  const here = location.hash || '#/';
  const nav = (href, label, sign) => h('a', { href, class: here === href ? 'cur' : null, 'aria-current': here === href ? 'page' : null }, icon(sign), label);
  side.replaceChildren(
    h('div', { class: 'side-head' }, h('a', { href: '#/', class: 'brand' }, 'AttractorStudio'), h('button', { class: 'icon-button', type: 'button', 'aria-label': '一覧を閉じる', title: '一覧を閉じる', onclick: () => setSide(false, !narrow()) }, icon('menu'))),
    h('nav', { class: 'side-list', 'aria-label': 'プロジェクト' }, nav('#/', 'ホーム', 'home'), h('div', { class: 'side-group row spread' }, pins.length ? 'ピン留め' : 'プロジェクト', h('a', { class: 'icon-button', href: '#/new', title: '新しいプロジェクト', 'aria-label': '新しいプロジェクト' }, icon('plus'))),
      list.length ? null : h('p', { class: 'small muted' }, 'まだありません'), pins.map(row), pins.length && rest.length ? h('div', { class: 'side-group' }, 'そのほか') : null, rest.map(row)),
    h('nav', { class: 'side-foot', 'aria-label': '共通の設定' }, h('div', { class: 'side-group' }, '共通の設定'), nav('#/ai', 'AI とモデル', 'model'), nav('#/rules', 'ルール', 'plan'), nav('#/skills', 'スキル', 'skill'), nav('#/vms', 'VM', 'screen'), nav('#/archive', 'アーカイブ', 'archive')));
  side.scrollTop = place;
}
function initSide() {
  const saved = localStorage.getItem(SIDE_KEY);
  setSide(narrow() ? false : saved ? saved === 'open' : true, false);
  document.getElementById('side-toggle').append(icon('menu'));
  document.getElementById('side-toggle').addEventListener('click', () => setSide(document.body.classList.contains('side-closed'), !narrow()));
  document.getElementById('side').addEventListener('click', (e) => { if (narrow() && e.target.closest('a')) setSide(false, false); });
  setInterval(renderSide, 10000);
}
