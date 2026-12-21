// AttractorStudio GUI. Plain DOM, no innerHTML: every text from the server is inserted as text.
'use strict';
const TOKEN = document.querySelector('meta[name="studio-token"]').content;
const view = document.getElementById('view');
let timer = null;
/** What the person typed on a project page, kept across the page's automatic refresh. */
const drafts = {};
const caps = {};
/** A one-time note for the next project page (e.g. a project was made but its draft could not start). */
let flash = null;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/** Folded sections the person opened, by key, so the page's automatic refresh does not close them. */
const openKeys = new Set();
let shownHash = null;
const show = (...nodes) => {
  const same = shownHash === location.hash; const y = window.scrollY;
  view.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined));
  for (const d of view.querySelectorAll('details[data-key]')) {
    if (openKeys.has(d.dataset.key)) d.open = true;
    d.addEventListener('toggle', () => { if (d.open) openKeys.add(d.dataset.key); else openKeys.delete(d.dataset.key); });
  }
  if (same) window.scrollTo(0, y); // a refresh of the same page keeps its place
  shownHash = location.hash;
};
/** Lines of the activity list the person opened, and what was fetched for them. */
const openSteps = new Set();
const stepCache = new Map();

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json', 'x-studio-token': TOKEN } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

const usd = (n) => (n === null || n === undefined ? '-' : '$' + Number(n).toFixed(2));
const mins = (ms) => (ms ? (ms / 60000).toFixed(1) + '分' : '-');
const ago = (t) => {
  if (!t) return '-';
  const s = (Date.now() - t) / 1000;
  return s < 90 ? `${Math.round(s)}秒前` : s < 5400 ? `${Math.round(s / 60)}分前` : s < 172800 ? `${Math.round(s / 3600)}時間前` : new Date(t).toLocaleString('ja-JP');
};
const STATUS = { done: '完了', running: '実行中', stopped: '途中で停止', waiting: '質問の答え待ち', new: '未開始' };
const REASON = { limit: '上限に到達', regression: '後退', stalled: '行き詰まり', safety: '安全停止', 'preflight-failed': '事前確認で停止', 'workdir-changed': 'ブランチが変わって停止', 'audit-invalid': '監査が無効' };
function badge(status) {
  const [k, r] = status.split(':');
  const cls = k === 'aborted' ? (r === 'safety' ? 's-safety' : 's-aborted') : 's-' + k;
  return h('span', { class: 'badge ' + cls }, k === 'aborted' ? `打ち切り（${REASON[r] || r}）` : STATUS[k] || k);
}
const ROLE = { dispatch: '振り分け役', build: '作る役', plan: '設計', code: 'コーディング', fix: '指摘の修正', council: '評議会', chair: '議長', audit: '監査', 'lens-code-review': 'コードレビュー', 'lens-spec-review': '仕様レビュー', research: '外部調査', inspect: '点検', verify: '指摘の確認', learn: '学び' };
const roleName = (r) => ROLE[r] || r;

function costBar(cost, cap) {
  const bar = h('div', { class: 'bar' }, h('span'));
  bar.firstChild.style.width = cap ? Math.min(100, (100 * cost) / cap) + '%' : '0';
  return h('div', { class: 'row' }, h('span', { class: 'small' }, `${usd(cost)} / ${usd(cap)}`), bar);
}
function passes(history, total) {
  const box = h('div', { class: 'passes', title: '巡ごとの合格数' });
  for (const n of history) { const s = h('span', { title: `${n}/${total ?? '?'}` }); s.style.height = total ? Math.max(4, (40 * n) / total) + 'px' : '4px'; box.append(s); }
  return h('div', { class: 'row' }, box, h('span', { class: 'small muted' }, history.length ? history.map((n) => `${n}`).join(' → ') + (total ? ` / ${total}` : '') : 'まだ採点なし'));
}

// A small Markdown subset (headings, lists, paragraphs, **bold**, `code`), built as DOM.
function inline(text) {
  const out = []; const re = /(\*\*[^*]+\*\*|`[^`]+`)/g; let i = 0; let m;
  while ((m = re.exec(text))) { if (m.index > i) out.push(text.slice(i, m.index)); out.push(m[0][0] === '`' ? h('code', {}, m[0].slice(1, -1)) : h('strong', {}, m[0].slice(2, -2))); i = re.lastIndex; }
  if (i < text.length) out.push(text.slice(i));
  return out;
}
function markdown(src) {
  const root = h('div', { class: 'md' }); let list = null; let fence = null;
  for (const line of src.split('\n')) {
    if (line.startsWith('```')) { if (fence) { root.append(h('pre', {}, fence.join('\n'))); fence = null; } else { fence = []; list = null; } continue; }
    if (fence) { fence.push(line); continue; }
    const hm = /^(#{1,3}) (.*)/.exec(line);
    const lm = /^\s*[-*] (.*)/.exec(line);
    if (hm) { list = null; root.append(h('h' + (hm[1].length + 1), {}, inline(hm[2]))); }
    else if (lm) { if (!list) { list = h('ul'); root.append(list); } list.append(h('li', {}, inline(lm[1]))); }
    else if (line.trim()) { list = null; root.append(h('p', {}, inline(line))); }
    else list = null;
  }
  if (fence) root.append(h('pre', {}, fence.join('\n')));
  return root;
}

// ---- views -------------------------------------------------------------------------------------------------------

async function projectsView() {
  const { root, projects } = await api('GET', '/api/projects');
  const cards = projects.map((p) => {
    const r = p.runs[0];
    return h('div', { class: 'card' },
      h('div', { class: 'row spread' }, h('a', { href: `#/p/${encodeURIComponent(p.name)}` }, h('strong', {}, titleOf(p))), r ? badge(r.status) : h('span', { class: 'muted small' }, '実行なし')),
      h('div', { class: 'small muted' }, p.managed ? 'この画面で作成' : 'コマンドで実行した記録', ` ・ 実行 ${p.runs.length} 回`, r ? ` ・ 最終更新 ${ago(r.lastActivity)}` : ''),
      r ? h('div', {}, passes(r.passHistory, r.criteria), costBar(r.costUsd, r.maxCostUsd), r.activeRole && r.status === 'running' ? h('div', { class: 'small' }, `いま: ${roleName(r.activeRole)}`) : null) : null);
  });
  show(h('div', { class: 'row spread' }, h('h1', {}, 'プロジェクト'), h('span', { class: 'muted small' }, root)),
    cards.length ? h('div', { class: 'grid' }, cards) : h('p', { class: 'muted' }, 'まだありません。「新しいプロジェクト」から作成できます。'));
  return 10000;
}

async function projectView(name) {
  const { projects } = await api('GET', '/api/projects');
  const p = projects.find((x) => x.name === name);
  if (!p) return show(h('p', { class: 'err' }, 'プロジェクトが見つかりません'));
  const running = p.runs.some((r) => r.status === 'running');
  const runsTable = h('table', {},
    h('tr', {}, h('th', {}, '実行'), h('th', {}, '状態'), h('th', {}, '合格数の推移'), h('th', { class: 'num' }, '費用'), h('th', {}, '最終更新')),
    p.runs.map((r) => h('tr', {},
      h('td', {}, h('a', { href: `#/r/${encodeURIComponent(name)}/${encodeURIComponent(r.id)}` }, r.id)), h('td', {}, badge(r.status)),
      h('td', {}, r.passHistory.join(' → ') + (r.criteria ? ` / ${r.criteria}` : '')), h('td', { class: 'num' }, `${usd(r.costUsd)} / ${usd(r.maxCostUsd)}`), h('td', {}, ago(r.lastActivity)))));
  let startBox = null;
  let teamBox = null;
  if (p.managed) {
    const o = p.project.options;
    const t = await api('GET', `/api/team?project=${encodeURIComponent(name)}`);
    const prop = t.proposal;
    const usable = !!(prop && prop.team && !prop.problems.length);
    if (drafts[name] === undefined) drafts[name] = (t.request || '').trim();
    const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(caps[name] ?? o.maxCostUsd) });
    cap.addEventListener('input', () => { caps[name] = cap.value; });
    const useTeam = h('input', { type: 'checkbox', checked: usable, disabled: !usable });
    const msg = h('span', { class: 'small' });
    const go = h('button', { class: 'primary', disabled: running || t.running }, '開始');
    let armed = false;
    go.addEventListener('click', async () => {
      if (!armed) { armed = true; go.textContent = `API 利用分で最大 $${cap.value} まで実行する`; return; }
      go.disabled = true; msg.textContent = '起動しています…';
      try { const r = await api('POST', '/api/start', { project: name, maxCostUsd: Number(cap.value), useTeam: useTeam.checked }); location.hash = `#/r/${encodeURIComponent(name)}/${encodeURIComponent(r.id)}`; }
      catch (e) { msg.textContent = e.message; msg.className = 'err'; go.disabled = false; armed = false; go.textContent = '開始'; }
    });

    // The dispatcher proposes the playbook and the team for the next run; the person reads it, then starts.
    const request = h('textarea', { placeholder: '任意。今回やってほしいこと（小さな修正なら、何をどう直すか）。空なら仕様どおりに作ります。' });
    request.value = drafts[name];
    request.addEventListener('input', () => { drafts[name] = request.value; });
    const dmsg = h('span', { class: 'small' });
    const askLabel = '振り分け役に進め方を提案させる';
    const ask = h('button', { disabled: running || t.running }, askLabel);
    let askArmed = false;
    ask.addEventListener('click', async () => {
      if (!askArmed) { askArmed = true; ask.textContent = 'API 利用分で最大 $0.60 を使って提案させる'; return; }
      ask.disabled = true; dmsg.textContent = '依頼しています…';
      try { await api('POST', '/api/dispatch', { project: name, request: request.value, maxCostUsd: Number(cap.value) }); render(); }
      catch (e) { dmsg.textContent = e.message; dmsg.className = 'err'; ask.disabled = false; askArmed = false; ask.textContent = askLabel; }
    });
    const pbOf = (id) => t.playbooks.find((x) => x.id === id) || { name: id, builder: 'split' };
    let proposalView = null;
    if (t.running) proposalView = h('div', {}, h('p', { class: 'small' }, '振り分け役が提案を作っています（1〜2分）…'), t.log ? h('pre', {}, t.log) : null);
    else if (prop) {
      const tm = prop.team;
      const pb = tm ? pbOf(tm.playbook) : null;
      const single = pb && pb.builder === 'single';
      const how = !tm ? [] : single
        ? [['作り方', '1人で作る'], ['作る役のモデル', pb.builderModel === 'coder' ? tm.models.coder : tm.models.build]]
        : [['作り方', '設計 → コーディング → 独立レビュー → 修正'], ['設計のモデル', tm.models.build], ['コーディングのモデル', tm.models.coder]];
      proposalView = h('div', {},
        h('h3', {}, `提案（${new Date(prop.proposedAt).toLocaleString('ja-JP')}、提案の費用 ${usd(prop.costUsd)}）`),
        tm ? h('table', {}, [
          ['進め方の型', `${pb.name}（${tm.playbook}）`], ...how, ['監査のモデル', tm.models.audit],
          ['評議会', tm.council ? '行き詰まったら開く' : '開かない'], ['仕様レビュー', tm.specReview ? 'あり' : 'なし'], ['監査後のコードレビュー', tm.codeReview ? 'あり' : 'なし'],
          ['巡数の上限', String(tm.maxRounds)],
          ['費用の目安', prop.estimate ? `ふつう ${usd(prop.estimate.typical)}、多いとき ${usd(prop.estimate.worst)}（これまでの実行からの概算）` : '-'],
          ['理由', tm.reasons], ['補足', tm.notes || 'なし'],
        ].map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))) : null,
        prop.warnings.length ? h('p', { class: 'small' }, '注意: ' + prop.warnings.join(' / ')) : null,
        prop.problems.length ? h('p', { class: 'err' }, 'この提案は使えません: ' + prop.problems.join(' / ')) : null);
    }
    const inspect = o.playbook === 'inspect';
    teamBox = inspect ? null : h('div', { class: 'card' }, h('h2', {}, '今回の進め方'),
      h('p', { class: 'small muted' }, '振り分け役（AI）が、仕様、今回の依頼、作業フォルダの中身、これまでの実行を読んで、進め方の型、役ごとのモデル、レビューの有無、巡数を提案します。提案を読んでから、下の「新しい実行」で使うかを選べます。押すと確認に変わり、もう一度押すと依頼します。'),
      h('label', {}, '今回の依頼'), request,
      h('div', { class: 'row' }, ask, dmsg), proposalView);

    startBox = inspect ? h('div', { class: 'card' }, h('h2', {}, '新しい点検'),
      h('p', { class: 'small muted' }, `作業フォルダ ${p.workdir} を点検します。作業フォルダは変えず、役は写しの上で読み、ビルドし、テストします。点検役が指摘を書き、確認役が1つずつ再現し、最後に直す指摘を選ぶカードが出ます。API 利用分で課金されます。押すと確認に変わり、もう一度押すと始まります。`),
      h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go, msg),
      running ? h('p', { class: 'small' }, '実行中の回があるため、終わるか停止するまで開始できません。') : null,
      h('h3', {}, '点検する範囲'), h('pre', {}, p.request || '(なし)'),
      h('h3', {}, '設定'), optionsTable(o))
    : h('div', { class: 'card' }, h('h2', {}, '新しい実行'),
      h('p', { class: 'small muted' }, `作業フォルダ ${p.workdir} で作らせます（作業フォルダに前の成果があれば、その続きから作ります）。API 利用分で課金されます。押すと確認に変わり、もう一度押すと始まります。`),
      h('label', { class: 'check' }, useTeam, usable ? '振り分け役の提案で始める（外すと、下の設定で新規構築として始めます）' : '振り分け役の提案はまだありません（下の設定で新規構築として始めます）'),
      h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go, msg),
      running ? h('p', { class: 'small' }, '実行中の回があるため、終わるか停止するまで開始できません。') : null,
      t.running ? h('p', { class: 'small' }, '振り分け役の提案が終わるまで開始できません。') : null,
      h('h3', {}, '設定（提案を使わないとき）'), optionsTable(o));
  }
  const extra = p.managed ? await Promise.all([defineCard(name), chatCard(name), ownNextCard(name, p.project.options.maxCostUsd), settingsCard(name, p, running), historyCard(name), gitCard(name)]) : [];
  const [defineBox, chatBox, ownBox, settingsBox, historyBox, gitBox] = extra;
  const note = flash ? h('p', { class: 'warn' }, flash) : null;
  flash = null;
  show(h('div', { class: 'row spread' }, titleBox(name, p), h('span', { class: 'muted small' }, p.workdir)), note, gitBox, defineBox, chatBox,
    h('div', { class: 'card' }, h('h2', {}, '実行の履歴'), p.runs.length ? runsTable : h('p', { class: 'muted' }, 'まだ実行していません。')),
    ownBox, teamBox, startBox, settingsBox, historyBox);
  return 10000;
}

function optionsTable(o) {
  const rows = o.playbook === 'inspect' ? [
    ['進め方の型', '点検（作業フォルダは変えない）'], ['点検役のモデル', o.buildModel || '既定'], ['確認役のモデル', o.auditModel || '既定'],
    ['道具の組', (o.toolkits || []).join(', ') || 'なし（いちばん強い閉じ込め）'],
    ['読み取り専用フォルダ', o.allowRead.join(', ') || 'なし'], ['必須コマンド', o.requireCmds.join(', ') || 'なし'],
  ] : [
    ['作り方', o.singleBuilder ? '1人で作る' : '設計 → コーディング → 独立レビュー → 修正'],
    ['設計（作る役）のモデル', o.buildModel || '既定'], ['コーディングのモデル', o.singleBuilder ? '-' : o.coderModel || '既定'], ['監査のモデル', o.auditModel || '既定'],
    ['評議会', o.council === false ? '開かない' : '行き詰まったら開く'], ['仕様レビュー', o.specReview ? 'あり' : 'なし'], ['監査後のコードレビュー', o.codeReview ? 'あり' : 'なし'],
    ['巡数の上限', String(o.maxRounds)], ['読み取り専用フォルダ', o.allowRead.join(', ') || 'なし'], ['必須コマンド', o.requireCmds.join(', ') || 'なし'],
    ['道具の組', (o.toolkits || []).join(', ') || 'なし（いちばん強い閉じ込め）'],
  ];
  return h('table', {}, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))));
}

const KIND = { say: '💬', read: '📖', write: '✏️', run: '▶', vm: '🖥', search: '🔎', agent: '👥', other: '・', error: '⚠', done: '✓' };
/** The plain-language kinds of work (see summarizeActivity in src/activity.ts): icon, word, colour class. */
const GROUP = {
  look: ['📖', '調べる'], edit: ['✏️', '書く'], test: ['🧪', 'テスト'], cmd: ['▶', 'コマンド'], screen: ['🖥', '画面確認'], web: ['🌐', 'ウェブ'],
  helper: ['👥', '手伝い'], trouble: ['⚠', 'つまずき'], plan: ['📝', '整理'], think: ['💭', '考え中'], done: ['✓', '終了'],
};
const g = (k) => GROUP[k] || ['・', k];

/** The share of each kind of work as one coloured bar with a legend. */
function mixBar(mix) {
  const total = Object.values(mix).reduce((a, b) => a + b, 0);
  if (!total) return null;
  const order = ['look', 'edit', 'test', 'cmd', 'screen', 'web', 'helper', 'trouble'];
  const bar = h('div', { class: 'mix' }, order.filter((k) => mix[k]).map((k) => { const s = h('span', { class: 'g-' + k, title: `${g(k)[1]} ${mix[k]}回` }); s.style.flex = String(mix[k]); return s; }));
  const legend = h('div', { class: 'legend small muted' }, order.filter((k) => mix[k]).map((k) => h('span', {}, h('i', { class: 'g-' + k }), `${g(k)[1]} ${Math.round((100 * mix[k]) / total)}%`)));
  return h('div', {}, bar, legend);
}

function activityCard(name, id, act, running) {
  if (!act.log) return running ? h('div', { class: 'card' }, h('h2', {}, 'いま動いている役'), h('p', { class: 'muted' }, 'まだ役は動き出していません（事前確認や VM の起動中かもしれません）。')) : null;
  const now = Date.now();
  const sm = act.summary || { steps: [], todos: [], mix: {}, files: [] };
  const quiet = act.lastAt ? (now - act.lastAt) / 1000 : 0;
  const live = act.running;
  // 1. Who, and for how long.
  const head = h('div', { class: 'row spread' },
    h('div', { class: 'row' }, h('span', { class: 'role-chip' + (live ? ' live' : '') }, roleName(act.role)),
      h('span', { class: 'small muted' }, live ? `始まって ${act.startedAt ? mins(now - act.startedAt) : '-'} ・ 最後の動き ${ago(act.lastAt)}` : `終わった役（${ago(act.lastAt)}）`)),
    sm.errors ? h('span', { class: 'small' + (sm.errors - sm.refused ? ' warn' : ' muted'), title: '閉じ込めで止められた操作は、作業フォルダの外に出ようとしたもので、想定どおりです' },
      `つまずき ${sm.errors - sm.refused} ・ 止められた操作 ${sm.refused}`) : null);
  // 2. What it is doing now, in one line, and what it last said.
  // The role's own words for what it is doing and why come first; the line built from its tool calls goes under them.
  const nowLine = sm.now || sm.intent ? h('div', { class: 'now g-' + (sm.now ? sm.now.group : 'think') + (live ? ' live' : '') }, h('span', { class: 'big' }, g(sm.now ? sm.now.group : 'think')[0]),
    h('div', {}, h('div', {}, (live ? '' : '最後: ') + (sm.intent || sm.now.text)), sm.intent && sm.now ? h('div', { class: 'small muted plain' }, sm.now.text) : null)) : null;
  const said = sm.said ? h('div', { class: 'said' }, sm.said) : null;
  const slow = live && quiet > 120 ? h('p', { class: 'small muted' }, 'しばらく新しい動きがありません。長い考えごとや、テストや VM の操作のような時間のかかるコマンドを待っている間は、表示が増えません。') : null;
  // 3. Its own to-do list.
  const todos = sm.todos.length ? h('div', {}, h('h3', {}, `この役のやること（${sm.todos.filter((t) => t.state === 'done').length}/${sm.todos.length}）`),
    h('ul', { class: 'todos' }, sm.todos.map((t) => h('li', { class: 't-' + t.state }, h('span', { class: 'icon' }, t.state === 'done' ? '✓' : t.state === 'now' ? '▶' : '○'), t.text)))) : null;
  // 4. The flow of its work: consecutive steps of one kind folded into a block.
  const flow = sm.steps.length ? h('div', {}, h('h3', {}, '作業の流れ（古い → 新しい）'),
    h('div', { class: 'flow' }, sm.steps.map((st, i) => h('div', { class: 'step g-' + st.group + (st.failed ? ' failed' : '') + (st.refusedOnly ? ' refused' : '') + (live && i === sm.steps.length - 1 ? ' current' : ''), title: st.first },
      h('div', {}, h('span', { class: 'icon' }, st.refusedOnly ? '🛡' : g(st.group)[0]), h('b', {}, st.refusedOnly ? '外への操作を拒否' : g(st.group)[1]), st.count > 1 ? h('span', { class: 'n' }, `×${st.count}`) : null),
      st.targets.length ? h('div', { class: 'targets' }, st.targets.join('、')) : null)))) : null;
  const files = sm.files.length ? h('div', {}, h('h3', {}, '書いたファイル'), h('div', { class: 'chips' }, sm.files.map((f) => h('span', { class: 'chip', title: f.file }, f.file.split('/').pop(), f.times > 1 ? h('span', { class: 'n' }, ` ×${f.times}`) : null)))) : null;
  // 5. Everything, for when the person wants the detail.
  // A click on a line shows the whole step: the full message, or the tool's whole input and output (fetched once).
  const stepLine = (it) => {
    const key = `${id}|${act.log}|${it.ref || ''}|${it.kind}|${it.text.slice(0, 40)}`;
    const more = h('div', { class: 'more' });
    const fill = () => {
      if (it.full) { more.replaceChildren(h('pre', {}, it.full)); return; }
      const got = stepCache.get(key);
      if (got) { more.replaceChildren(...(got.error ? [h('p', { class: 'err' }, got.error)] : [h('div', { class: 'small muted' }, got.tool), h('pre', {}, got.input), got.output ? h('div', { class: 'small muted' }, '結果') : null, got.output ? h('pre', {}, got.output) : null].filter(Boolean))); return; }
      more.replaceChildren(h('span', { class: 'small muted' }, '読み込んでいます…'));
      api('GET', `/api/activity-detail?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&log=${encodeURIComponent(act.log)}&ref=${encodeURIComponent(it.ref)}`)
        .then((d) => { stepCache.set(key, d); fill(); }).catch((e) => { stepCache.set(key, { error: e.message }); fill(); });
    };
    const can = !!(it.full || it.ref);
    const li = h('li', { class: 'k-' + it.kind + (it.sub ? ' sub' : '') + (can ? ' can-open' : ''), title: can ? 'クリックで全文' : '' },
      h('div', { class: 'line' }, h('span', { class: 'icon' }, KIND[it.kind] || '・'), h('span', {}, it.text)), more);
    if (can) {
      if (openSteps.has(key)) fill(); else more.hidden = true;
      li.firstChild.addEventListener('click', () => {
        if (openSteps.has(key)) { openSteps.delete(key); more.hidden = true; } else { openSteps.add(key); more.hidden = false; fill(); }
      });
    }
    return li;
  };
  const list = h('ul', { class: 'activity' }, act.items.slice().reverse().map(stepLine));
  const details = h('details', { class: 'raw', 'data-key': `raw|${id}` }, h('summary', {}, `細かい記録（新しい順、${act.items.length}件。行をクリックで全文）`), list);
  const shotUrl = act.shot ? `/api/shot?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&t=${Math.round(act.shot.at)}` : null;
  const shot = shotUrl ? h('div', {}, h('h3', {}, 'VM の最新の画面'), h('a', { href: shotUrl, target: '_blank', rel: 'noopener' }, h('img', { class: 'shot', alt: 'VM の最新の画面', src: shotUrl })), h('p', { class: 'small muted' }, `${ago(act.shot.at)}（${act.shot.name}）`)) : null;
  const main = h('div', {}, nowLine, said, slow, flow, mixBar(sm.mix), files);
  return h('div', { class: 'card' }, h('h2', {}, live ? 'いま動いている役' : '最後に動いた役'), head,
    todos || shot ? h('div', { class: 'two' }, main, h('div', {}, todos, shot)) : main, details);
}

const short = (m) => String(m || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2');
const STEP = { done: '済', now: '動作中', todo: 'これから', failed: '途中で止まった' };
/** One council: why it met, where it is, and one column per member (first answer, answer after reading the others) plus the chair. */
function councilCard(c) {
  const TRIG = { flat: '横ばい', persistent: '居座る指摘', regression: '後退', lead: '設計役の申し出' };
  const phase = (xs) => (xs.every((x) => x.state === 'done') ? 'done' : xs.some((x) => x.state === 'now') ? 'now' : xs.some((x) => x.state === 'failed') ? 'failed' : xs.some((x) => x.state === 'done') ? 'now' : 'todo');
  const phases = [['それぞれが答える', phase(c.members.map((m) => m.first))], ['他の答えを読んで答え直す', phase(c.members.map((m) => m.final))], ['議長がまとめる', phase([c.chair.answer])],
    ['決定を設計役へ渡す', c.live ? 'todo' : 'done']];
  const strip = h('div', { class: 'pipes' }, phases.map(([label, st]) => h('div', { class: 'pipe ' + (st === 'done' ? 'done' : st === 'now' && c.live ? 'current' : st === 'failed' ? 'failed' : 'todo') }, h('b', {}, label), h('span', { class: 'small muted' }, STEP[st]))));
  const ans = (title, a, extra) => h('div', { class: 'ans a-' + a.state }, h('div', { class: 'small muted' }, `${title}・${STEP[a.state]}`), a.gist ? h('div', {}, a.gist) : null, extra);
  const changed = (a) => a.changed === null || a.changed === undefined ? null : h('div', { class: 'small ' + (a.changed ? 'warn' : 'muted') }, a.changed ? '考えを変えた' : '考えは変えていない', a.why ? `：${a.why}` : '');
  const cols = h('div', { class: 'council-cols' },
    c.members.map((m, i) => h('div', { class: 'member' + ([m.first, m.final].some((x) => x.state === 'now') ? ' speaking' : '') }, h('b', {}, `委員 ${String.fromCharCode(65 + i)}`), h('span', { class: 'small muted' }, ` ${short(m.model)}`),
      ans('最初の答え', m.first), ans('答え直し', m.final, changed(m.final)))),
    h('div', { class: 'member chair' + (c.chair.answer.state === 'now' ? ' speaking' : '') }, h('b', {}, '議長'), h('span', { class: 'small muted' }, ` ${short(c.chair.model)}`), ans('決定', c.chair.answer)));
  return h('div', { class: 'card' + (c.live ? ' ask' : '') }, h('div', { class: 'row spread' }, h('h2', {}, `評議会（${c.round}巡の前）`), c.live ? h('span', { class: 'role-chip live' }, '開催中') : h('span', { class: 'small muted' }, usd(c.costUsd))),
    h('p', {}, '開かれた理由: ', c.triggers.map((t) => TRIG[t.kind] || t.kind).join('、')), h('p', { class: 'small muted' }, c.triggers.map((t) => t.detail).join(' / ')),
    strip, cols);
}

const JUDGE = { done: '完了', progress: '前進', flat: '横ばい', regression: '後退', stalled: '行き詰まり', limit: '上限' };
/** The run as a row of role blocks per round: done ones with time and cost, the one running now, and the ones still to come. */
function pipeline(s, activeRole, running) {
  if (!s) return null;
  const c = s.config || {};
  const plan = c.playbook === 'inspect' ? ['inspect', 'verify'] : c.singleBuilder || !c.coder ? ['build', 'audit'] : ['plan', 'code', 'lens-code-review', 'fix', 'audit'];
  const rows = [];
  const rounds = new Map();
  for (const r of s.lensRuns || []) { if (!rounds.has(0)) rounds.set(0, []); rounds.get(0).push(r); }
  for (const a of s.attempts || []) { if (!rounds.has(a.round)) rounds.set(a.round, []); rounds.get(a.round).push(...a.runs.map((r) => ({ ...r, judged: a.judgement }))); }
  const last = Math.max(0, ...[...rounds.keys()]);
  for (const [round, runs] of [...rounds].sort((x, y) => x[0] - y[0])) {
    // A council is one block however many member runs it took.
    const isCouncil = (r) => r.role === 'council' || r.role === 'chair';
    const council = (s.councils || []).filter((cc) => cc.round === round).map((cc) => h('div', { class: 'pipe council', title: '行き詰まりの兆しがあったので、巡の前に複数の委員で進め方を相談しました' }, h('b', {}, '✓ 評議会'), h('span', { class: 'small muted' }, `委員 ${cc.members.length}人・${usd(cc.costUsd)}`)));
    if (s.councilNow && s.councilNow.round === round) council.push(h('div', { class: 'pipe current' }, h('b', {}, '評議会'), h('span', { class: 'small' }, `開催中・委員 ${s.councilNow.members.length}人`)));
    const blocks = council.concat(runs.filter((r) => !isCouncil(r)).map((r) => h('div', { class: 'pipe done', title: r.endReason }, h('b', {}, roleName(r.role)), h('span', { class: 'small muted' }, `${mins(r.durationMs)} ・ ${usd(r.costUsd)}`))));
    const att = (s.attempts || []).filter((a) => a.round === round).pop();
    if (round === last && running && activeRole && round > 0) {
      if (activeRole !== 'council' && activeRole !== 'chair') blocks.push(h('div', { class: 'pipe current' }, h('b', {}, roleName(activeRole)), h('span', { class: 'small' }, '動作中')));
      const seen = new Set(runs.map((r) => r.role).concat(activeRole));
      const at = activeRole === 'council' || activeRole === 'chair' ? -1 : plan.indexOf(activeRole);
      for (const p of plan.slice(at + 1)) if (!seen.has(p)) blocks.push(h('div', { class: 'pipe todo' }, h('b', {}, roleName(p)), h('span', { class: 'small muted' }, p === 'fix' ? '指摘があれば' : 'これから')));
    }
    if (att && att.judgement) blocks.push(h('div', { class: 'pipe judge j-' + att.judgement.state }, h('b', {}, '判定'), h('span', { class: 'small' }, `${JUDGE[att.judgement.state] || att.judgement.state}・合格 ${att.judgement.passCount}`)));
    rows.push(h('div', { class: 'pipe-row' }, h('span', { class: 'round small muted' }, round === 0 ? '開始前' : `${round}巡`), h('div', { class: 'pipes' }, blocks)));
  }
  // A round that has started but has no finished role yet.
  if (running && activeRole && !rounds.has(last + 1) && (s.attempts || []).every((a) => a.judgement)) {
    const blocks = [h('div', { class: 'pipe current' }, h('b', {}, roleName(activeRole)), h('span', { class: 'small' }, '動作中'))];
    for (const p of plan.slice(plan.indexOf(activeRole) + 1)) blocks.push(h('div', { class: 'pipe todo' }, h('b', {}, roleName(p)), h('span', { class: 'small muted' }, p === 'fix' ? '指摘があれば' : 'これから')));
    rows.push(h('div', { class: 'pipe-row' }, h('span', { class: 'round small muted' }, `${last + 1}巡`), h('div', { class: 'pipes' }, blocks)));
  }
  return rows.length ? h('div', { class: 'card' }, h('h2', {}, '進み具合'), rows) : null;
}

/** The lead's questions as cards: pick an option (the lead's choice is preselected and marked) or write your own. */
function questionsCard(name, id, qs, inspect) {
  const msg = h('span', { class: 'small' });
  const picks = qs.map((q) => {
    const group = `q-${id}-${q.id}`;
    const radios = q.options.map((o, i) => h('label', { class: 'option' + (o.chosen ? ' recommended' : '') },
      h('input', { type: 'radio', name: group, value: String(i), ...(o.chosen ? { checked: true } : {}) }),
      h('span', {}, h('b', {}, o.label), o.chosen ? h('span', { class: 'tag' }, inspect ? 'おすすめ' : '設計役の仮の選択') : null, o.note ? h('div', { class: 'small muted' }, o.note) : null)));
    const own = h('textarea', { class: 'short', placeholder: q.options.length ? '任意。選択肢にない答えや補足' : '答えを書いてください（空なら設計役の読み方で進みます）' });
    const card = h('div', { class: 'question' }, h('h3', {}, `${q.id}. ${q.text}`), q.detail ? h('p', { class: 'small muted' }, q.detail) : null, ...radios, own);
    return { q, card, own, group };
  });
  const send = async () => {
    msg.textContent = '送っています…'; msg.className = 'small';
    const answers = picks.map(({ q, own, group }) => {
      const r = document.querySelector(`input[name="${CSS.escape(group)}"]:checked`);
      return { id: q.id, ...(r ? { choice: Number(r.value) } : {}), ...(own.value.trim() ? { text: own.value.trim() } : {}) };
    });
    try { await api('POST', '/api/answer', { project: name, id, answers }); msg.textContent = '答えを渡して再開しました'; render(); }
    catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  return h('div', { class: 'card ask' }, h('h2', {}, inspect ? '直す指摘を選んでください（答えると点検を終えます）' : '設計役からの質問（答えると続きから再開します）'),
    h('p', { class: 'small muted' }, inspect ? '確認役が再現できた指摘だけを出しています。「直す」を選んだものが、次の小さな修正の依頼（loop/fix-request.md）になります。'
      : '仕様の読み方に関わる点だけを聞いています。選んだ答えはこの先の全ての役に仕様の一部として渡ります。'),
    ...picks.map((p) => p.card), h('div', { class: 'row' }, h('button', { class: 'primary', onclick: send }, inspect ? '選んで点検を終える' : '答えて再開'), msg));
}

/** After a finished inspection: start a quick fix of the findings the person chose (two presses, with a cap). */
function fixCard(name, id, s, d) {
  const fixId = `${id}-fix`;
  if (d.runIds && d.runIds.includes(fixId)) {
    return h('div', { class: 'card' }, h('h2', {}, '選んだ指摘の修正'), h('p', {}, '修正の実行があります: ', h('a', { href: `#/r/${encodeURIComponent(name)}/${encodeURIComponent(fixId)}` }, fixId)));
  }
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(s.config.limits.maxCostUsd) });
  const msg = h('span', { class: 'small' });
  const go = h('button', { class: 'primary' }, '修正を始める');
  let armed = false;
  go.addEventListener('click', async () => {
    if (!armed) { armed = true; go.textContent = `API 利用分で最大 $${cap.value} まで修正する`; return; }
    go.disabled = true; msg.textContent = '起動しています…';
    try { const r = await api('POST', '/api/fix', { project: name, id, maxCostUsd: Number(cap.value) }); location.hash = `#/r/${encodeURIComponent(name)}/${encodeURIComponent(r.id)}`; }
    catch (e) { msg.textContent = e.message; msg.className = 'err'; go.disabled = false; armed = false; go.textContent = '修正を始める'; }
  });
  return h('div', { class: 'card' }, h('h2', {}, '選んだ指摘を直す'),
    h('p', { class: 'small muted' }, '「直す」を選んだ指摘を、作業フォルダで「小さな修正」の進め方で直します。指摘ごとに再現してから最小の変更で直し、直す前は落ちて直したあとは通るテストを足します。監査役が、指摘ごとに再現しなくなったか、前に通っていたテストが通るか、ほかが変わっていないかを確かめます。変更が広がったときは新規構築の進め方へ自動で移ります。作業フォルダが点検した版のままでないと始められません。API 利用分で課金されます。押すと確認に変わり、もう一度押すと始まります。'),
    h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go, msg));
}

/** The inspect playbook's result: each finding with the verifier's verdict, and the score against the answer key if one was given. */
const SEV_JA = { critical: '重大', major: '中', minor: '軽微', unknown: '不明' };
function inspectionCard(ins) {
  const V = { confirmed: ['再現した', 'ok'], 'not-reproduced': ['再現しなかった', 'muted'], 'not-a-problem': ['問題ではない', 'muted'] };
  const sc = ins.score;
  const rows = ins.findings.map((f) => {
    const v = ins.verdicts.find((x) => x.id === f.id);
    const [label, cls] = v ? V[v.verdict] : ['未確認', 'warn'];
    const sv = v && v.severity && v.severity !== 'unknown' ? v.severity : f.severity;
    return h('tr', {}, h('td', {}, h('b', {}, f.id), ' ', f.title, f.plain ? h('div', { class: 'small muted' }, f.plain) : null), h('td', {}, SEV_JA[sv] || sv), h('td', { class: 'small' }, f.where),
      h('td', { class: 'verdict v-' + (v ? v.verdict : 'none') }, label), h('td', { class: 'small muted' }, v ? v.note : ''));
  });
  return h('div', { class: 'card' }, h('h2', {}, '点検の結果'),
    sc ? h('div', { class: 'row' },
      h('div', { class: 'stat' }, h('b', {}, `${sc.found.length}/${sc.expected}`), h('span', { class: 'small muted' }, '既知の問題を発見')),
      h('div', { class: 'stat' }, h('b', {}, String(sc.confirmed)), h('span', { class: 'small muted' }, '再現した指摘')),
      h('div', { class: 'stat' + (sc.falseAlarms ? ' bad' : '') }, h('b', {}, String(sc.falseAlarms)), h('span', { class: 'small muted' }, '誤った指摘')),
      sc.missed.length ? h('span', { class: 'small muted' }, `見逃し: ${sc.missed.join(', ')}`) : null) : null,
    ins.findings.length ? h('table', {}, h('tr', {}, h('th', {}, '指摘'), h('th', {}, '重さ'), h('th', {}, '場所'), h('th', {}, '確認役'), h('th', {}, 'メモ')), rows) : h('p', {}, '点検役は問題を見つけませんでした。'),
    ins.problems.length ? h('p', { class: 'small warn' }, ins.problems.join(' / ')) : null);
}

async function runView(name, id) {
  const d = await api('GET', `/api/run?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`);
  const live = await api('GET', `/api/activity?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`).catch(() => null);
  const cv = ((await api('GET', `/api/council?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`).catch(() => null)) || { councils: [] }).councils;
  const liveCouncil = cv.find((c) => c.live);
  const ins = d.files.includes('loop/inspection.json')
    ? await api('GET', `/api/file?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent('loop/inspection.json')}`).then((r) => JSON.parse(r.text)).catch(() => null) : null;
  const s = d.state; const b = d.brief;
  const msg = h('span', { class: 'small' });
  const act = async (what, label) => {
    msg.textContent = `${label}…`;
    try { await api('POST', `/api/${what}`, { project: name, id }); msg.textContent = `${label}しました`; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  // A safety stop can be a detector error; the re-check reads the saved logs again and clears only a false alarm.
  const recheck = async () => {
    msg.textContent = '調べ直しています…';
    try {
      const r = await api('POST', '/api/recheck', { project: name, id });
      msg.textContent = r.cleared ? '誤判定でした。続きから再開できます。' : `止めたままにします: ${r.message}`;
      if (r.cleared) render();
    } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const buttons = h('div', { class: 'row' },
    d.stoppable ? h('button', { class: 'danger', onclick: () => act('stop', '停止') }, '停止') : null,
    !d.stoppable && s && !s.final && !s.waiting ? h('button', { class: 'primary', onclick: () => act('resume', '再開') }, `続きから再開（上限 ${usd(s.config.limits.maxCostUsd)} の残り）`) : null,
    !d.stoppable && s?.final?.reason === 'safety' ? h('button', { onclick: recheck }, '安全判定を調べ直す（費用なし）') : null, msg);
  const head = h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h1', {}, id), badge(b.status)),
    h('div', { class: 'small muted' }, h('a', { href: `#/p/${encodeURIComponent(name)}` }, (d.project && d.project.title) || name), ` ・ 最終更新 ${ago(b.lastActivity)}`, s ? ` ・ 経過（役の合計） ${mins(s.elapsedMs)}` : '', s?.config?.playbook ? ` ・ 進め方 ${s.config.playbook}` : ''),
    passes(b.passHistory, b.criteria), costBar(b.costUsd, b.maxCostUsd),
    s?.kept?.length ? h('p', { class: 'small warn' }, `作業フォルダを戻す前に、studio が作っていない変更を残しました: ${s.kept.map((k) => k.ref).join('、')}（git checkout <名前> -- . で取り出せます）`) : null,
    b.activeRole ? h('p', {}, b.status === 'running' ? `いま動いている役: ${roleName(b.activeRole)}` : `記録のないまま止まった役: ${roleName(b.activeRole)}（この分の費用は合計に入っていません）`) : null,
    buttons);
  const preflight = async () => {
    msg.textContent = '事前確認を始めています…';
    try { await api('POST', '/api/preflight', { project: name }); msg.textContent = '事前確認を始めました。結果はプロジェクトの「設定と事前確認」に出ます。'; } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const after = d.stoppable ? null : await afterRunCard(name, id, d, { recheck, resume: () => act('resume', '再開'), preflight, msg: h('span') });

  const runs = [];
  for (const r of s?.lensRuns ?? []) runs.push(['開始前', r]);
  for (const a of s?.attempts ?? []) for (const r of a.runs) runs.push([`${a.round}巡${a.attempt > 1 ? '（やり直し）' : ''}`, r]);
  const model = (role, r) => { if (r && r.model) return r.model; const c = s?.config; if (!c) return ''; if (role === 'council' || role === 'chair') return ''; return role === 'code' || role === 'fix' ? c.coder?.model : role === 'audit' || role.startsWith('lens') ? c.audit.model : c.build.model; };
  const runTable = h('table', {}, h('tr', {}, h('th', {}, '巡'), h('th', {}, '役'), h('th', {}, 'モデル'), h('th', { class: 'num' }, '時間'), h('th', { class: 'num' }, '費用'), h('th', {}, '終了'), h('th', { class: 'num' }, 'フォルダ外（通った数）')),
    runs.map(([k, r]) => h('tr', {}, h('td', {}, k), h('td', {}, roleName(r.role)), h('td', { class: 'small' }, model(r.role, r) || ''), h('td', { class: 'num' }, mins(r.durationMs)), h('td', { class: 'num' }, usd(r.costUsd)), h('td', {}, r.endReason),
      h('td', { class: 'num' + (r.escapes ? ' err' : '') }, `${r.outsideAttempts}（${r.escapes}）`))));
  const TRIG = { flat: '横ばい', persistent: '居座る指摘', regression: '後退', lead: '設計役の申し出' };
  const councils = (s?.councils ?? []).map((c) => h('li', {}, `${c.round}巡の前: ${c.triggers.map((t) => TRIG[t.kind] || t.kind).join('、')}（${usd(c.costUsd)}、委員 ${c.members.join(' / ')}、議長 ${c.chair}）`,
    h('div', { class: 'small muted' }, c.triggers.map((t) => t.detail).join(' / '))));
  const switches = (s?.switches ?? []).map((w) => h('li', {}, `${w.round}巡のあと: ${w.from} → ${w.to}（${w.reason}）`));
  const judged = (s?.attempts ?? []).filter((a) => a.judgement).map((a) => h('li', {}, `${a.round}巡: ${a.judgement.state}（合格 ${a.judgement.passCount}）${a.judgement.reason}`));

  const viewer = h('div');
  const files = h('div', { class: 'files' }, d.files.map((f) => h('a', { href: '#', onclick: async (e) => {
    e.preventDefault();
    try { const { text } = await api('GET', `/api/file?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(f)}`); viewer.replaceChildren(h('h3', {}, f), f.endsWith('.json') ? h('pre', {}, text) : markdown(text)); }
    catch (err) { viewer.replaceChildren(h('p', { class: 'err' }, err.message)); }
  } }, f)));

  show(head, after, d.questions && d.questions.length && !d.stoppable ? questionsCard(name, id, d.questions, s?.config?.playbook === 'inspect') : null, pipeline(s, b.activeRole, b.status === 'running'), ins ? inspectionCard(ins) : null,
    s?.config?.playbook === 'inspect' && s.final?.kind === 'done' && d.files.includes('loop/fix-request.md') && !d.stoppable ? fixCard(name, id, s, d) : null, liveCouncil ? councilCard(liveCouncil) : null, live ? activityCard(name, id, live, b.status === 'running') : null,
    h('div', { class: 'card' }, h('h2', {}, '役ごとの実行'), runs.length ? runTable : h('p', { class: 'muted' }, 'まだ役は動いていません。'), judged.length ? h('div', {}, h('h3', {}, '判定の経過'), h('ul', {}, judged)) : null,
      switches.length ? h('div', {}, h('h3', {}, '進め方の切り替え'), h('ul', {}, switches)) : null,
      (s?.learned ?? []).length ? h('div', {}, h('h3', {}, 'この実行に渡した学び'), h('ul', {}, s.learned.map((i) => h('li', { class: 'small' }, `${i.id}（確信度 ${i.confidence}）${i.when} → ${i.do}`)))) : null,
      (s?.learnLog ?? []).length ? h('div', {}, h('h3', {}, '実行のあとで学んだこと'), h('ul', {}, s.learnLog.map((l) => h('li', { class: 'small' }, l)))) : null,
      councils.length ? h('div', {}, h('h3', {}, '評議会'), h('ul', {}, councils), h('p', { class: 'small muted' }, '決定と各委員の答えは「報告と監査」の loop/councils にあります。')) : null),
    ...cv.filter((c) => !c.live).map((c) => h('details', { class: 'card', 'data-key': `council|${id}|${c.round}` }, h('summary', {}, `評議会（${c.round}巡の前）の委員ごとの答え`), councilCard(c))),
    h('div', { class: 'two' },
      h('div', { class: 'card' }, h('h2', {}, '引き継ぎメモ（STATUS.md）'), d.status ? markdown(d.status) : h('p', { class: 'muted' }, 'まだありません。')),
      h('div', { class: 'card' }, h('h2', {}, '報告と監査'), d.files.length ? files : h('p', { class: 'muted' }, 'まだありません。'), viewer)),
    h('div', { class: 'card' }, h('h2', {}, '進行役のログ'), d.log !== null ? h('pre', {}, d.log || '（まだ出力なし）') : h('p', { class: 'muted small' }, 'この画面から起動した実行だけ表示できます。')));
  if (d.questions && d.questions.length && !d.stoppable) return null; // do not wipe answers being chosen
  return b.status === 'running' ? 4000 : 15000;
}

async function newView() {
  const def = await api('GET', '/api/defaults');
  const o = def.options;
  const f = {
    name: h('input', { type: 'text', placeholder: '例: color-enhancer（英小文字・数字・ハイフン）' }),
    title: h('input', { type: 'text', maxlength: '60', placeholder: '任意。画面に出す名前（日本語可、あとから変えられます）' }),
    folder: h('input', { type: 'text', placeholder: `任意。絶対パス。空なら ${def.root}/<名前> に新しく作ります` }),
    wish: h('textarea', { placeholder: '任意。作りたいもの、直したいこと（ざっくりで構いません）。書くと、聞き取り役が仕様と合格基準の草案を書き、あなたが直して承認します。' }),
    spec: h('textarea', { placeholder: '任意。何を作るか。入力、出力、守るべきこと、作ってはいけないもの。書きかけでも構いません。' }),
    rules: h('textarea', { placeholder: '任意。このプロジェクトだけの決まり（使う言語や道具、テストの流儀など）。' }),
    build: h('input', { type: 'text', placeholder: `既定: ${def.roles.build}` }), coder: h('input', { type: 'text', placeholder: `既定: ${def.roles.coder ?? def.roles.build}` }),
    audit: h('input', { type: 'text', placeholder: `既定: ${def.roles.audit}` }),
    single: h('input', { type: 'checkbox', checked: o.singleBuilder }), specReview: h('input', { type: 'checkbox', checked: o.specReview }), council: h('input', { type: 'checkbox', checked: o.council !== false }), codeReview: h('input', { type: 'checkbox', checked: o.codeReview }),
    cap: h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(o.maxCostUsd) }),
    rounds: h('input', { type: 'number', class: 'narrow', min: '1', max: '10', step: '1', value: String(o.maxRounds) }),
    allowRead: h('textarea', { class: 'short' }), cmds: h('input', { type: 'text', value: o.requireCmds.join(', ') }),
  };
  f.kits = (def.toolkits || []).map((k) => ({ name: k.name, box: h('input', { type: 'checkbox', checked: (o.toolkits || []).includes(k.name) }), detail: k.detail }));
  f.allowRead.value = o.allowRead.join('\n');
  f.allowRead.style.minHeight = '48px';

  const rows = h('tbody');
  const addRow = (it = { id: '', text: '', how: '', required: true }) => {
    const tr = h('tr', {},
      h('td', {}, h('input', { type: 'text', value: it.id, placeholder: 'F1' })), h('td', {}, h('input', { type: 'text', value: it.text, placeholder: '満たすべきこと' })),
      h('td', {}, h('input', { type: 'text', value: it.how, placeholder: '確かめ方（1行）' })), h('td', {}, h('input', { type: 'checkbox', checked: it.required })),
      h('td', {}, h('button', { onclick: () => tr.remove() }, '削除')));
    rows.append(tr);
  };
  addRow();
  const readFile = (input, cb) => input.addEventListener('change', async () => { const file = input.files[0]; if (file) cb(await file.text()); });
  const specFile = h('input', { type: 'file', accept: '.md,.txt' }); readFile(specFile, (t) => { f.spec.value = t; plan(); });
  const critFile = h('input', { type: 'file', accept: '.json' });
  const err = h('p', { class: 'err' });
  readFile(critFile, (t) => {
    try { const c = JSON.parse(t); rows.replaceChildren(); for (const it of c.items || []) addRow(it); err.textContent = ''; plan(); } catch (e) { err.textContent = 'criteria.json を読めません: ' + e.message; }
  });
  const items = () => [...rows.children].map((tr) => { const i = tr.querySelectorAll('input'); return { id: i[0].value.trim(), text: i[1].value.trim(), how: i[2].value.trim(), required: i[3].checked }; }).filter((x) => x.id || x.text);

  // What pressing the button will do, from what is filled in: said before it is pressed.
  const what = h('p', { class: 'small' });
  const submit = h('button', { class: 'primary' }, 'プロジェクトを作成');
  let armed = false;
  const plan = () => {
    armed = false;
    const wish = !!f.wish.value.trim(); const spec = !!f.spec.value.trim(); const crit = items().length > 0;
    what.className = 'small';
    if (wish && spec && crit) { what.textContent = '仕様と合格基準でプロジェクトを作り、聞き取り役が要望をもとに仕様を詰めた草案を書きます（API 利用分で最大 $1）。草案を承認するまでは、書いた仕様のまま作ることもできます。'; submit.textContent = '作成して草案を作る'; }
    else if (wish && spec) { what.textContent = '書きかけの仕様と要望から、聞き取り役が仕様と合格基準の草案を書きます（API 利用分で最大 $1）。直して承認すると作れるようになります。'; submit.textContent = '作成して草案を作る'; }
    else if (wish) { what.textContent = '要望から、聞き取り役が仕様と合格基準の草案を書きます（API 利用分で最大 $1）。直して承認すると作れるようになります。'; submit.textContent = '作成して草案を作る'; }
    else if (spec && crit) { what.textContent = '仕様と合格基準でプロジェクトを作ります。すぐに「新しい実行」で作れます。'; submit.textContent = 'プロジェクトを作成'; }
    else if (spec) { what.textContent = '合格基準が無いときは、要望も書いてください（聞き取り役が合格基準を作ります）。'; what.className = 'small warn'; submit.textContent = 'プロジェクトを作成'; }
    else { what.textContent = '要望か仕様のどちらか（両方でも）を書いてください。'; what.className = 'small muted'; submit.textContent = 'プロジェクトを作成'; }
  };
  for (const el of [f.wish, f.spec]) el.addEventListener('input', plan);
  rows.addEventListener('input', plan);
  plan();

  submit.addEventListener('click', async () => {
    const wish = f.wish.value.trim();
    if (wish && !armed) { armed = true; submit.textContent = '作成して、API 利用分で最大 $1 で草案を作る'; return; }
    const its = items();
    const name = f.name.value.trim();
    const body = {
      name, title: f.title.value, folder: f.folder.value.trim(), wish, spec: f.spec.value, rules: f.rules.value,
      criteria: its.length ? JSON.stringify({ schema: 1, title: name || 'project', items: its }) : '',
      options: {
        buildModel: f.build.value.trim(), coderModel: f.coder.value.trim(), auditModel: f.audit.value.trim(), singleBuilder: f.single.checked, specReview: f.specReview.checked, codeReview: f.codeReview.checked, council: f.council.checked,
        maxCostUsd: Number(f.cap.value), maxRounds: Number(f.rounds.value),
        allowRead: f.allowRead.value.split('\n').map((x) => x.trim()).filter(Boolean), requireCmds: f.cmds.value.split(',').map((x) => x.trim()).filter(Boolean),
        toolkits: f.kits.filter((k) => k.box.checked).map((k) => k.name),
      },
    };
    submit.disabled = true; err.textContent = '';
    try {
      const r = await api('POST', '/api/projects-new', body);
      if (r.define) {
        try { await api('POST', '/api/next', { project: name, proposal: { playbook: 'define', title: '案件定義', request: wish, maxCostUsd: 1 } }); }
        catch (e) { flash = `プロジェクトは作りましたが、草案の作成を始められませんでした: ${e.message}（下の「次の実行を自分で決める」で案件定義を選ぶと始められます）`; }
      }
      location.hash = `#/p/${encodeURIComponent(name)}`;
      renderSide();
    } catch (e) { err.textContent = e.message; submit.disabled = false; plan(); }
  });

  show(h('h1', {}, '新しいプロジェクト'),
    h('p', { class: 'small muted' }, '要望と仕様は両方書けます。仕様と合格基準がそろっていれば、すぐ作れるプロジェクトになります。要望を書くと、聞き取り役が（仕様があればそれをもとに）草案を書き、あなたが直して承認します。手元に既にあるフォルダは ', h('a', { href: '#/import' }, '「フォルダを取り込む」'), ' から写して登録します。'),
    h('div', { class: 'card' },
      h('div', { class: 'two' }, h('div', {}, h('label', {}, '名前（フォルダと記録の名前。あとから変えられません）'), f.name), h('div', {}, h('label', {}, '表示名'), f.title)),
      h('label', {}, '作業フォルダ'), f.folder,
      h('p', { class: 'small muted' }, `既にファイルがあるフォルダを指定すると、写さずにそのまま使います（実行の前に git の状態を確かめ、今のブランチにコミットを積みます）。記録は ${def.root}/<名前>-studio-runs に入ります。`)),
    h('div', { class: 'card' }, h('label', {}, '要望'), f.wish,
      h('label', {}, '仕様', h('span', { class: 'small muted' }, '（ファイルから読み込む: '), specFile, h('span', { class: 'small muted' }, '）')), f.spec),
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, '合格基準'), h('span', { class: 'small' }, 'criteria.json から読み込む: ', critFile)),
      h('p', { class: 'small muted' }, '「完了」の意味です。監査役が1項目ずつ、確かめ方に書いた方法で判定します。必須の項目がすべて合格すると完了です。要望を書いたときは空でも構いません（聞き取り役が書きます）。'),
      h('table', { class: 'crit' }, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, '内容'), h('th', {}, '確かめ方'), h('th', {}, '必須'), h('th'))), rows),
      h('button', { onclick: () => addRow() }, '行を追加')),
    h('div', { class: 'card' }, h('label', {}, 'プロジェクトの決まり'), f.rules),
    h('div', { class: 'card' }, h('h2', {}, '進め方'),
      h('label', { class: 'check' }, f.single, '1人で作る（オフ: 設計 → コーディング → 独立レビュー → 修正）'),
      h('div', { class: 'two' }, h('div', {}, h('label', {}, '設計（作る役）のモデル'), f.build), h('div', {}, h('label', {}, 'コーディングのモデル'), f.coder)),
      h('label', {}, '監査のモデル'), f.audit,
      h('label', { class: 'check' }, f.council, '行き詰まったら評議会を開く（横ばい、居座る指摘、後退、設計役の申し出。1回 最大3ドル、1実行で2回まで）'),
      h('label', { class: 'check' }, f.specReview, '開始前に仕様レビュー（EGM、1回 約2ドル）'),
      h('label', { class: 'check' }, f.codeReview, '監査のあとにもコードレビュー（ponytail、1回 約0.3ドル）'),
      h('div', { class: 'row' }, h('span', {}, '費用の上限（既定）$'), f.cap, h('span', {}, '巡数の上限'), f.rounds),
      h('label', {}, '読み取り専用で見せるフォルダ（道具の置き場。1行に1つ）'), f.allowRead,
      h('label', {}, '事前確認で動くことを確かめるコマンド（カンマ区切り）'), f.cmds,
      h('label', {}, '道具の組（選んだ道具に要る場所とライブラリの取得先だけを開けます。ホームフォルダは読めないまま、API キーは役のコマンドから見えません）'),
      ...f.kits.map((k) => h('label', { class: 'check' }, k.box, k.detail))),
    what, err, submit);
  return 0;
}

// ---- routing -----------------------------------------------------------------------------------------------------

async function render() {
  clearTimeout(timer);
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  let again = 0;
  try {
    versionBanner();
    renderSide();
    if (parts[0] === 'new') again = await newView();
    else if (parts[0] === 'import') again = await importView();
    else if (parts[0] === 'vms') again = await vmsView();
    else if (parts[0] === 'ai') again = await aiView();
    else if (parts[0] === 'skills') again = await skillsView();
    else if (parts[0] === 'p' && parts[1]) again = await projectView(parts[1]);
    else if (parts[0] === 'r' && parts[1] && parts[2]) again = await runView(parts[1], parts[2]);
    else again = await projectsView();
  } catch (e) { show(h('p', { class: 'err' }, e.message)); }
  if (again) timer = setTimeout(() => { if (!document.activeElement || !['INPUT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) render(); else timer = setTimeout(render, again); }, again);
}
window.addEventListener('hashchange', render);
initSide();
render();
