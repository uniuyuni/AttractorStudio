// AttractorStudio GUI. Plain DOM, no innerHTML: every text from the server is inserted as text.
'use strict';
const TOKEN = document.querySelector('meta[name="studio-token"]').content;
const view = document.getElementById('view');
let timer = null;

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
const show = (...nodes) => { view.replaceChildren(...nodes); };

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
const STATUS = { done: '完了', running: '実行中', stopped: '途中で停止', new: '未開始' };
const REASON = { limit: '上限に到達', regression: '後退', stalled: '行き詰まり', safety: '安全停止', 'preflight-failed': '事前確認で停止', 'audit-invalid': '監査が無効' };
function badge(status) {
  const [k, r] = status.split(':');
  const cls = k === 'aborted' ? (r === 'safety' ? 's-safety' : 's-aborted') : 's-' + k;
  return h('span', { class: 'badge ' + cls }, k === 'aborted' ? `打ち切り（${REASON[r] || r}）` : STATUS[k] || k);
}
const ROLE = { build: '作る役', plan: '設計', code: 'コーディング', fix: '指摘の修正', council: '評議会', chair: '議長', audit: '監査', 'lens-code-review': 'コードレビュー', 'lens-spec-review': '仕様レビュー' };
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
      h('div', { class: 'row spread' }, h('a', { href: `#/p/${encodeURIComponent(p.name)}` }, h('strong', {}, p.name)), r ? badge(r.status) : h('span', { class: 'muted small' }, '実行なし')),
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
  if (p.managed) {
    const o = p.project.options;
    const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(o.maxCostUsd) });
    const msg = h('span', { class: 'small' });
    const go = h('button', { class: 'primary', disabled: running }, '開始');
    let armed = false;
    go.addEventListener('click', async () => {
      if (!armed) { armed = true; go.textContent = `API 利用分で最大 $${cap.value} まで実行する`; return; }
      go.disabled = true; msg.textContent = '起動しています…';
      try { const r = await api('POST', '/api/start', { project: name, maxCostUsd: Number(cap.value) }); location.hash = `#/r/${encodeURIComponent(name)}/${encodeURIComponent(r.id)}`; }
      catch (e) { msg.textContent = e.message; msg.className = 'err'; go.disabled = false; armed = false; go.textContent = '開始'; }
    });
    startBox = h('div', { class: 'card' }, h('h2', {}, '新しい実行'),
      h('p', { class: 'small muted' }, `作業フォルダ ${p.workdir} で最初から作らせます（作業フォルダに前の成果があれば、その続きから作ります）。API 利用分で課金されます。押すと確認に変わり、もう一度押すと始まります。`),
      h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go, msg),
      running ? h('p', { class: 'small' }, '実行中の回があるため、終わるか停止するまで開始できません。') : null,
      h('h3', {}, '設定'), optionsTable(o));
  }
  show(h('div', { class: 'row spread' }, h('h1', {}, name), h('span', { class: 'muted small' }, p.workdir)), startBox,
    h('div', { class: 'card' }, h('h2', {}, '実行の履歴'), p.runs.length ? runsTable : h('p', { class: 'muted' }, 'まだ実行していません。')));
  return 10000;
}

function optionsTable(o) {
  const rows = [
    ['作り方', o.singleBuilder ? '1人で作る' : '設計 → コーディング → 独立レビュー → 修正'],
    ['設計（作る役）のモデル', o.buildModel || '既定'], ['コーディングのモデル', o.singleBuilder ? '-' : o.coderModel || '既定'], ['監査のモデル', o.auditModel || '既定'],
    ['評議会', o.council === false ? '開かない' : '行き詰まったら開く'], ['仕様レビュー', o.specReview ? 'あり' : 'なし'], ['監査後のコードレビュー', o.codeReview ? 'あり' : 'なし'],
    ['巡数の上限', String(o.maxRounds)], ['読み取り専用フォルダ', o.allowRead.join(', ') || 'なし'], ['必須コマンド', o.requireCmds.join(', ') || 'なし'],
  ];
  return h('table', {}, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))));
}

async function runView(name, id) {
  const d = await api('GET', `/api/run?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`);
  const s = d.state; const b = d.brief;
  const msg = h('span', { class: 'small' });
  const act = async (what, label) => {
    msg.textContent = `${label}…`;
    try { await api('POST', `/api/${what}`, { project: name, id }); msg.textContent = `${label}しました`; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const buttons = h('div', { class: 'row' },
    d.stoppable ? h('button', { class: 'danger', onclick: () => act('stop', '停止') }, '停止') : null,
    !d.stoppable && s && !s.final ? h('button', { class: 'primary', onclick: () => act('resume', '再開') }, `続きから再開（上限 ${usd(s.config.limits.maxCostUsd)} の残り）`) : null, msg);
  const head = h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h1', {}, id), badge(b.status)),
    h('div', { class: 'small muted' }, h('a', { href: `#/p/${encodeURIComponent(name)}` }, name), ` ・ 最終更新 ${ago(b.lastActivity)}`, s ? ` ・ 経過（役の合計） ${mins(s.elapsedMs)}` : ''),
    passes(b.passHistory, b.criteria), costBar(b.costUsd, b.maxCostUsd),
    b.activeRole ? h('p', {}, b.status === 'running' ? `いま動いている役: ${roleName(b.activeRole)}` : `記録のないまま止まった役: ${roleName(b.activeRole)}（この分の費用は合計に入っていません）`) : null,
    s && s.final ? h('p', { class: 'small' }, `${s.final.reason}: ${s.final.detail}`) : null, buttons);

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
  const judged = (s?.attempts ?? []).filter((a) => a.judgement).map((a) => h('li', {}, `${a.round}巡: ${a.judgement.state}（合格 ${a.judgement.passCount}）${a.judgement.reason}`));

  const viewer = h('div');
  const files = h('div', { class: 'files' }, d.files.map((f) => h('a', { href: '#', onclick: async (e) => {
    e.preventDefault();
    try { const { text } = await api('GET', `/api/file?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(f)}`); viewer.replaceChildren(h('h3', {}, f), f.endsWith('.json') ? h('pre', {}, text) : markdown(text)); }
    catch (err) { viewer.replaceChildren(h('p', { class: 'err' }, err.message)); }
  } }, f)));

  show(head,
    h('div', { class: 'card' }, h('h2', {}, '役ごとの実行'), runs.length ? runTable : h('p', { class: 'muted' }, 'まだ役は動いていません。'), judged.length ? h('div', {}, h('h3', {}, '判定の経過'), h('ul', {}, judged)) : null,
      councils.length ? h('div', {}, h('h3', {}, '評議会'), h('ul', {}, councils), h('p', { class: 'small muted' }, '決定と各委員の答えは「報告と監査」の loop/councils にあります。')) : null),
    h('div', { class: 'two' },
      h('div', { class: 'card' }, h('h2', {}, '引き継ぎメモ（STATUS.md）'), d.status ? markdown(d.status) : h('p', { class: 'muted' }, 'まだありません。')),
      h('div', { class: 'card' }, h('h2', {}, '報告と監査'), d.files.length ? files : h('p', { class: 'muted' }, 'まだありません。'), viewer)),
    h('div', { class: 'card' }, h('h2', {}, '進行役のログ'), d.log !== null ? h('pre', {}, d.log || '（まだ出力なし）') : h('p', { class: 'muted small' }, 'この画面から起動した実行だけ表示できます。')));
  return b.status === 'running' ? 4000 : 15000;
}

async function newView() {
  const def = await api('GET', '/api/defaults');
  const o = def.options;
  const f = {
    name: h('input', { type: 'text', placeholder: '例: color-enhancer（英小文字・数字・ハイフン）' }),
    spec: h('textarea', { placeholder: '何を作るか。入力、出力、守るべきこと、作ってはいけないもの。' }),
    rules: h('textarea', { placeholder: '任意。このプロジェクトだけの決まり（使う言語や道具、テストの流儀など）。' }),
    build: h('input', { type: 'text', placeholder: `既定: ${def.roles.build}` }), coder: h('input', { type: 'text', placeholder: `既定: ${def.roles.coder ?? def.roles.build}` }),
    audit: h('input', { type: 'text', placeholder: `既定: ${def.roles.audit}` }),
    single: h('input', { type: 'checkbox', checked: o.singleBuilder }), specReview: h('input', { type: 'checkbox', checked: o.specReview }), council: h('input', { type: 'checkbox', checked: o.council !== false }), codeReview: h('input', { type: 'checkbox', checked: o.codeReview }),
    cap: h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(o.maxCostUsd) }),
    rounds: h('input', { type: 'number', class: 'narrow', min: '1', max: '10', step: '1', value: String(o.maxRounds) }),
    allowRead: h('textarea', { class: 'short' }), cmds: h('input', { type: 'text', value: o.requireCmds.join(', ') }),
  };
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
  const specFile = h('input', { type: 'file', accept: '.md,.txt' }); readFile(specFile, (t) => { f.spec.value = t; });
  const critFile = h('input', { type: 'file', accept: '.json' });
  const err = h('p', { class: 'err' });
  readFile(critFile, (t) => {
    try { const c = JSON.parse(t); rows.replaceChildren(); for (const it of c.items || []) addRow(it); err.textContent = ''; } catch (e) { err.textContent = 'criteria.json を読めません: ' + e.message; }
  });

  const submit = h('button', { class: 'primary' }, 'プロジェクトを作成');
  submit.addEventListener('click', async () => {
    const items = [...rows.children].map((tr) => { const i = tr.querySelectorAll('input'); return { id: i[0].value.trim(), text: i[1].value.trim(), how: i[2].value.trim(), required: i[3].checked }; }).filter((x) => x.id || x.text);
    const body = {
      name: f.name.value.trim(), spec: f.spec.value, rules: f.rules.value,
      criteria: { schema: 1, title: f.name.value.trim() || 'project', items },
      options: {
        buildModel: f.build.value.trim(), coderModel: f.coder.value.trim(), auditModel: f.audit.value.trim(), singleBuilder: f.single.checked, specReview: f.specReview.checked, codeReview: f.codeReview.checked, council: f.council.checked,
        maxCostUsd: Number(f.cap.value), maxRounds: Number(f.rounds.value),
        allowRead: f.allowRead.value.split('\n').map((x) => x.trim()).filter(Boolean), requireCmds: f.cmds.value.split(',').map((x) => x.trim()).filter(Boolean),
      },
    };
    submit.disabled = true; err.textContent = '';
    try { const p = await api('POST', '/api/projects', body); location.hash = `#/p/${encodeURIComponent(p.name)}`; } catch (e) { err.textContent = e.message; submit.disabled = false; }
  });

  show(h('h1', {}, '新しいプロジェクト'),
    h('p', { class: 'muted small' }, `作業フォルダは ${def.root}/<名前> に空で作られ、記録は ${def.root}/<名前>-studio-runs に入ります。素材が必要なら、作成後に作業フォルダへ置いてから開始してください。`),
    h('div', { class: 'card' }, h('label', {}, '名前'), f.name,
      h('label', {}, '仕様', h('span', { class: 'small muted' }, '（ファイルから読み込む: '), specFile, h('span', { class: 'small muted' }, '）')), f.spec),
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, '合格基準'), h('span', { class: 'small' }, 'criteria.json から読み込む: ', critFile)),
      h('p', { class: 'small muted' }, '「完了」の意味です。監査役が1項目ずつ、確かめ方に書いた方法で判定します。必須の項目がすべて合格すると完了です。'),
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
      h('label', {}, '事前確認で動くことを確かめるコマンド（カンマ区切り）'), f.cmds),
    err, submit);
  return 0;
}

// ---- routing -----------------------------------------------------------------------------------------------------

async function render() {
  clearTimeout(timer);
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  let again = 0;
  try {
    if (parts[0] === 'new') again = await newView();
    else if (parts[0] === 'p' && parts[1]) again = await projectView(parts[1]);
    else if (parts[0] === 'r' && parts[1] && parts[2]) again = await runView(parts[1], parts[2]);
    else again = await projectsView();
  } catch (e) { show(h('p', { class: 'err' }, e.message)); }
  if (again) timer = setTimeout(() => { if (!document.activeElement || !['INPUT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) render(); else timer = setTimeout(render, again); }, again);
}
window.addEventListener('hashchange', render);
render();
