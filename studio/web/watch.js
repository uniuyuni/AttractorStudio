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
const LOOK_ICONS = ['📱', '🖥️', '🌐', '🛠️', '🎨', '📷', '🎵', '🎮', '📊', '📝', '📦', '🔍', '🧪', '🤖', '🚀', '⭐'];
const hashOf = (t) => { let n = 0; for (const c of t) n = (n * 31 + c.codePointAt(0)) >>> 0; return n; };
/** Without a setting, projects still differ: the colour follows from the name, the icon is the first letter shown. */
const colorOf = (p) => (p.look && p.look.color) || Object.keys(LOOK_COLORS)[hashOf(p.name) % 8];
const iconOf = (p) => (p.look && p.look.icon) || [...titleOf(p)][0].toUpperCase();
const tile = (p, cls = '') => h('span', { class: `tile c-${colorOf(p)} ${cls}`, 'aria-hidden': 'true' }, iconOf(p));

async function setLook(name, change) {
  await api('POST', '/api/project-look', { project: name, ...change });
  await renderSide();
}
const pinned = (p) => !!(p.look && p.look.pinned);
function pinButton(p, small = false) {
  const on = pinned(p);
  return h('button', { class: 'quiet pin' + (on ? ' on' : ''), 'aria-pressed': String(on), title: on ? 'ピン留めを外す' : '一覧の上にピン留めする', 'aria-label': on ? 'ピン留めを外す' : 'ピン留めする', onclick: async (e) => { e.preventDefault(); await setLook(p.name, { pinned: !on }); render(); } }, '📌', small ? '' : on ? ' 固定中' : ' 固定');
}

let lookOpen = null;
function lookEditor(p) {
  const msg = h('span', { class: 'small' });
  const set = (change) => async () => { try { await setLook(p.name, change); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const own = h('input', { type: 'text', class: 'narrow', maxlength: '16', placeholder: '1文字', value: '', 'aria-label': 'アイコンにする絵文字か文字' });
  own.addEventListener('keydown', (e) => { if (e.key === 'Enter') set({ icon: own.value.trim() })(); });
  const look = p.look || {};
  return h('div', { class: 'card look' },
    h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, '色とアイコン'), h('button', { class: 'quiet', onclick: () => { lookOpen = null; render(); } }, '閉じる')),
    h('div', { class: 'row swatches' }, Object.entries(LOOK_COLORS).map(([c, ja]) => h('button', { class: `swatch c-${c}`, title: ja, 'aria-label': ja, 'aria-pressed': String(look.color === c), onclick: set({ color: c }) }, look.color === c ? '✓' : ''))),
    h('div', { class: 'row icons' }, LOOK_ICONS.map((i) => h('button', { class: 'quiet icon-pick', 'aria-pressed': String(look.icon === i), onclick: set({ icon: i }) }, i)), own, h('button', { class: 'quiet', onclick: () => set({ icon: own.value.trim() })() }, 'この文字にする')),
    h('div', { class: 'row' }, look.color || look.icon ? h('button', { class: 'quiet', onclick: set({ color: null, icon: null }) }, '元に戻す') : null, msg));
}

// ---- what waits for the person ----

const ATTENTION = { question: ['?', '質問に答える', 'a-ask'], draft: ['?', '草案を見る', 'a-ask'], history: ['?', '要約を見る', 'a-ask'], stopped: ['!', '理由を見る', 'a-stop'], done: ['✓', '結果を見る', 'a-done'] };
const attentionHref = (p, a) => a.run ? `#/r/${enc(p.name)}/${enc(a.run)}` : a.kind === 'history' ? `#/p/${enc(p.name)}/settings` : `#/p/${enc(p.name)}`;
function attentionRow(p, a, withProject = true) {
  const [mark, go, cls] = ATTENTION[a.kind];
  return h('div', { class: `attention ${cls}` }, withProject ? tile(p) : h('span', { class: 'mark' }, mark),
    h('div', { class: 'grow' }, withProject ? h('b', {}, titleOf(p)) : null, h('div', {}, a.title), a.run ? h('div', { class: 'small muted' }, a.run) : null),
    a.dismissable ? h('button', { class: 'quiet', onclick: async () => { await setLook(p.name, { seen: a.run }); render(); } }, '確認済みにする') : null,
    h('a', { href: attentionHref(p, a), class: a.dismissable ? 'button' : 'primary' }, go));
}

/** The running role in one line: who, on which model, for how long, and when it last moved. */
/** What came of the last press of "go on": it stays on the page until the next one. */
function pressCard(name, p) {
  if (!p) return null;
  const at = new Date(p.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  if (p.phase === 'working') return h('p', { class: 'small muted', role: 'status' }, `${at} に再開して、いま動いています。`);
  const ran = p.ranMs < 90_000 ? `${Math.round(p.ranMs / 1000)}秒` : `${Math.round(p.ranMs / 60_000)}分`;
  const [title, text] = {
    refused: [`${at} の再開は、できませんでした`, p.refused],
    starting: [`${at} に再開を受け付けました`, '準備をしています。役が動き始めると「実行中」に変わります。'],
    ended: [`${at} に再開しましたが、${ran}動いて止まりました`, 'いまは動いていません。理由と次の操作は、このページの下のカードにあります。'],
    'never-started': [`${at} の再開は、始まる前に止まりました`, `いまは動いていません。${p.reason ? `理由: ${p.reason}` : '「記録」の「進行役のログ」の最後に手がかりがあります。'}`],
  }[p.phase];
  return h('div', { class: 'card press', role: 'status' }, h('h2', {}, title), h('p', {}, text, p.other ? [' ', h('a', { href: `#/r/${enc(name)}/${enc(p.other)}` }, 'その実行を開く')] : null));
}
function roleLine(r) {
  if (r.wait) return h('div', { class: 'row role-line' }, h('span', { class: 'role-chip' }, '枠が戻るのを待っています'), h('span', { class: 'small muted' }, `${r.wait.why}。${resetText(r.wait.until)} ごろに自動で続けます`));
  if (r.active.length > 1) return h('div', { class: 'role-lines' }, h('div', { class: 'small muted' }, `${teamName(r.active)}が同時に作業中`), r.active.map(oneRole));
  if (!r.active.length) return h('div', { class: 'row role-line' }, h('span', { class: 'role-chip live' }, '次の役の準備中'), h('span', { class: 'small muted' }, '閉じ込めの確認や、前の結果の判定をしています'));
  return oneRole(r.active[0]);
}
function oneRole(a) {
  const quiet = (Date.now() - a.lastAt) / 60000;
  return h('div', { class: 'row role-line' }, h('span', { class: 'role-chip live' }, seatName(a)), modelChip(a.model),
    h('span', { class: 'small muted' }, `始まって ${mins(Date.now() - a.startedAt)} ・ ${a.checking ? '閉じ込めの確認中' : `最後の動き ${ago(a.lastAt)}`}`),
    quiet > 10 ? h('span', { class: 'small warn' }, `${Math.round(quiet)}分 動きがありません`) : null);
}

function runningCard(p, r) {
  return h('a', { class: 'card running-card', href: `#/r/${enc(p.name)}/${enc(r.id)}` },
    h('div', { class: 'row' }, tile(p), h('b', { class: 'grow' }, titleOf(p)), h('span', { class: 'small muted' }, r.id)),
    roleLine(r), p.now ? h('div', { class: 'now-line' }, p.now) : null,
    costBar(r.costUsd, r.maxCostUsd), r.passHistory.length ? passes(r.passHistory, r.criteria) : null);
}

function projectCard(p) {
  const r = p.runs[0];
  return h('div', { class: 'card project-card' },
    h('div', { class: 'row' }, tile(p), h('a', { class: 'grow', href: `#/p/${enc(p.name)}` }, h('strong', {}, titleOf(p))), pinButton(p, true)),
    h('div', { class: 'row small muted' }, r ? badge(r.left ? 'check' : r.status) : null, h('span', {}, p.managed ? '' : 'コマンドで実行した記録 ・ ', `実行 ${p.runs.length} 回`, r ? ` ・ 最終更新 ${ago(r.lastActivity)}` : '')),
    r ? passes(r.passHistory, r.criteria) : null, r ? costBar(r.costUsd, r.maxCostUsd) : null);
}

async function projectsView(show) {
  const { root, projects } = await api('GET', '/api/projects');
  const waiting = projects.flatMap((p) => p.attention.map((a) => ({ p, a })));
  const order = { question: 0, draft: 1, history: 2, stopped: 3, done: 4 };
  waiting.sort((x, y) => order[x.a.kind] - order[y.a.kind]);
  const going = projects.flatMap((p) => p.runs.filter((r) => r.status === 'running').map((r) => runningCard(p, r)));
  const pins = projects.filter(pinned); const rest = projects.filter((p) => !pinned(p));
  const grid = (list) => h('div', { class: 'grid' }, list.map(projectCard));
  show(h('div', { class: 'row spread' }, h('h1', {}, 'プロジェクト'), h('div', { class: 'row' }, notifyButton(), h('span', { class: 'muted small' }, root))),
    projects.length ? null : h('p', { class: 'muted' }, 'まだありません。「新しいプロジェクト」から作成できます。'),
    waiting.length ? h('section', {}, h('h2', {}, `あなたの番（${waiting.length}）`), h('div', { class: 'card list' }, waiting.map(({ p, a }) => attentionRow(p, a)))) : projects.length ? h('p', { class: 'small muted' }, 'あなたを待っているものはありません。') : null,
    going.length ? h('section', {}, h('h2', {}, `いま動いている（${going.length}）`), h('div', { class: 'grid wide' }, going)) : null,
    pins.length ? h('section', {}, h('h2', {}, '📌 ピン留め'), grid(pins)) : null,
    rest.length ? h('section', {}, h('h2', {}, pins.length ? 'そのほか' : 'すべてのプロジェクト'), grid(rest)) : null);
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
  } }, on ? '🔔 通知オン' : '🔕 通知オフ');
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
  const going = projects.some((p) => p.runs.some((r) => r.status === 'running'));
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
/** The mark that matters when switching: running, waiting for the person, stopped, done. What waits comes first. */
function sideMark(p) {
  const r = p.runs.find((x) => x.status === 'running') || p.runs[0];
  const ask = p.attention.find((a) => a.kind === 'question' || a.kind === 'draft' || a.kind === 'history');
  if (r && r.status === 'running') return ['●', 's-running', r.wait ? '枠が戻るのを待っています' : r.active.length > 1 ? `${teamName(r.active)}が作業中` : r.active.length ? `${seatName(r.active[0])}${r.active[0].model ? `（${modelName(r.active[0].model)}）` : ''}` : '次の役の準備中'];
  if (p.define === 'running') return ['●', 's-running', '案件定義の草案を作成中'];
  if (ask) return ['?', 's-waiting', ask.kind === 'question' ? '質問の答え待ち' : ask.kind === 'draft' ? '草案の承認待ち' : '要約の承認待ち'];
  if (!r) return ['○', 's-new', '実行なし'];
  if (r.status === 'done') return ['✓', 's-done', '完了'];
  if (r.left) return ['…', 's-waiting', STATUS.check];
  if (r.status.startsWith('aborted:')) { const why = r.status.slice(8); return ['!', why === 'safety' ? 's-safety' : 's-aborted', REASON[why] || '未完了']; }
  return ['○', 's-stopped', STATUS[r.status] || r.status];
}
let lastProjects = [];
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
    const [mark, cls, text] = sideMark(p);
    return h('a', { href: `#/p/${enc(p.name)}`, class: p.name === current ? 'cur' : null, title: p.workdir },
      tile(p), h('span', { class: 'side-name' }, titleOf(p), h('span', { class: 'side-sub' }, h('span', { class: `mark ${cls}` }, mark), ' ', text)));
  };
  const pins = list.filter(pinned); const rest = list.filter((p) => !pinned(p));
  const place = side.scrollTop;
  side.replaceChildren(
    h('div', { class: 'side-head' }, h('a', { href: '#/' }, 'すべてのプロジェクト'), h('a', { href: '#/new', title: '新しいプロジェクト' }, '＋ 新規')),
    h('nav', { class: 'side-list' }, list.length ? null : h('p', { class: 'small muted' }, 'まだありません'),
      pins.length ? h('div', { class: 'side-group' }, '📌 ピン留め') : null, pins.map(row),
      pins.length && rest.length ? h('div', { class: 'side-group' }, 'そのほか') : null, rest.map(row)),
    h('div', { class: 'side-foot' }, h('a', { href: '#/import' }, 'フォルダを取り込む'), h('a', { href: '#/ai' }, 'AI とモデル'), h('a', { href: '#/rules' }, 'ルール'), h('a', { href: '#/skills' }, 'スキル'), h('a', { href: '#/vms' }, 'VM'), h('a', { href: '#/archive' }, 'アーカイブ')));
  side.scrollTop = place;
}
function initSide() {
  const saved = localStorage.getItem(SIDE_KEY);
  setSide(narrow() ? false : saved ? saved === 'open' : true, false);
  document.getElementById('side-toggle').addEventListener('click', () => setSide(document.body.classList.contains('side-closed'), !narrow()));
  document.getElementById('side').addEventListener('click', (e) => { if (narrow() && e.target.closest('a')) setSide(false, false); });
  setInterval(renderSide, 10000);
}
