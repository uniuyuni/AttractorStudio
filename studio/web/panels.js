// AttractorStudio GUI, part 2: what comes after a run, the project chat, settings, imports, earlier conversations,
// drafts and VMs. Uses h(), api(), show(), usd(), markdown(), render() from app.js (loaded after this file; these
// functions are only called once both are loaded). No innerHTML: every text from the server is inserted as text.
'use strict';

const enc = encodeURIComponent;
const PB_JA = { build: '新規構築', 'quick-fix': '小さな修正', inspect: '点検', review: '全体レビュー', diagnose: '診断', refactor: 'リファクタリング', 'add-tests': 'テスト追加', restructure: '構成整理', define: '案件定義' };
const pbName = (id) => PB_JA[id] || id;
/** What the person typed into proposal cards, kept across the automatic refresh. */
const nextDrafts = {};

/** Said while the server has not answered yet: nothing has started. */
const ASKING = '頼んでいます…';

/** A button that asks once more before it does anything that costs money or cannot be undone. */
function twoPress(label, confirmLabel, run, cls = 'primary', disabled = false) {
  const b = h('button', { class: cls, disabled }, label);
  const msg = h('span', { class: 'small', role: 'status' });
  let armed = false;
  b.addEventListener('click', async () => {
    if (!armed) { armed = true; holdUntil = Date.now() + 60_000; b.textContent = typeof confirmLabel === 'function' ? confirmLabel() : confirmLabel; return; }
    b.disabled = true; msg.textContent = ASKING; msg.className = 'small';
    try { await run(msg); if (msg.textContent === ASKING) msg.textContent = '受け付けました'; } catch (e) { msg.textContent = e.message; msg.className = 'err'; b.disabled = false; armed = false; b.textContent = label; }
  });
  return h('span', { class: 'row' }, b, msg);
}

/** The run's name: the project's, then the playbook's or the person's own word. `d.tag` holds what was typed. */
function runNameField(name, d, playbook) {
  const tag = h('input', { type: 'text', class: 'tag-input', maxlength: '40', placeholder: playbook, value: d.tag || '', 'aria-label': '実行の名前の後ろの部分' });
  tag.addEventListener('input', () => { d.tag = tag.value.trim(); });
  return { el: h('div', { class: 'row small' }, h('span', {}, `実行の名前 ${name}-`), tag, h('span', { class: 'muted' }, '英数字と - _ .。空なら左の薄い文字。同じ名前があるときだけ -2 から番号が付きます')), playbook: (id) => { tag.placeholder = id; }, value: () => (d.tag ? { tag: d.tag } : {}) };
}

/** One proposed next run: the person can edit the request and the cap, then starts it with two presses. */
function proposalCard(name, n, key, pay, note, open = false) {
  const k = `${name}|${key}`;
  const d = nextDrafts[k] || (nextDrafts[k] = { request: n.request, cap: String(n.maxCostUsd) });
  const req = h('textarea', { rows: String(Math.min(12, d.request.split('\n').length + 2)) }); req.value = d.request;
  req.addEventListener('input', () => { d.request = req.value; });
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '30', step: '0.5', value: d.cap });
  cap.addEventListener('input', () => { d.cap = cap.value; });
  const nameField = runNameField(name, d, n.playbook);
  const start = twoPress('この内容で始める', () => payAsk(n.playbook === 'define' ? pay.draft : pay.run, cap.value, '実行する'), async (msg) => {
    const r = await api('POST', '/api/next', { project: name, proposal: { ...n, request: req.value, maxCostUsd: Number(cap.value), ...nameField.value() } });
    delete nextDrafts[k];
    if (r.define) { msg.textContent = '聞き取り役が草案を書いています'; location.hash = `#/p/${enc(name)}`; render(); }
    else location.hash = `#/r/${enc(name)}/${enc(r.id)}`;
  });
  return h('details', { class: 'proposal', 'data-key': `proposal|${k}`, open: open || null },
    h('summary', {}, h('span', { class: 'grow' }, h('b', {}, n.title), n.why ? h('span', { class: 'small muted' }, n.why) : null), h('span', { class: 'tag' }, pbName(n.playbook))), note ? h('p', { class: 'small warn' }, note) : null,
    h('label', { class: 'small' }, '役に渡す依頼（直してから始められます）'), req, n.playbook === 'define' ? null : nameField.el,
    h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, start));
}

/** What the person can do after a run, in three parts: the one step that helps most, why it stopped, and other ways on. */
async function afterRunCard(name, id, d, actions) {
  const ex = d.explain;
  const steps = d.state && d.state.final ? (await api('GET', `/api/next-steps?project=${enc(name)}&id=${enc(id)}`).catch(() => ({ steps: [] }))).steps : [];
  if (!ex && !steps.length) return null;
  const btn = { recheck: actions.recheck, resume: actions.resume, preflight: actions.preflight, settings: () => { location.hash = `#/p/${enc(name)}/settings`; } };
  // Everything is made, something could not be looked at: only the audit again.
  const again = ex && ex.actions.some((a) => a.kind === 'audit-again') ? (() => {
    const cap = h('input', { type: 'number', class: 'narrow', min: '1', max: '30', step: '0.5', value: '4', 'aria-label': '確認の上限（ドル）', 'data-keep': `again|${name}|${id}` });
    return h('div', { class: 'row step-now' }, twoPress('確認だけやり直す', () => payAsk(d.pay.run, cap.value, 'やり直す'), async () => { try { await api('POST', '/api/audit-again', { project: name, id, usd: Number(cap.value) }); } finally { render(); } }),
      h('label', { class: 'inline' }, '上限 $', cap));
  })() : null;
  // More money for a run that ended at its cap: the two presses with the amount are the go-ahead, like any start.
  const more = ex && ex.actions.some((a) => a.kind === 'raise') ? (() => {
    const spent = d.state.costUsd;
    const cap = h('input', { type: 'number', class: 'narrow', min: String(Math.ceil(spent + 0.5)), max: '100', step: '0.5', value: String(Math.ceil(spent + 8)), 'aria-label': '新しい上限（ドル）', 'data-keep': `raise|${name}|${id}|${spent.toFixed(2)}` });
    return h('div', { class: 'row step-now' }, twoPress('上限を上げて続ける', () => payAsk(d.pay.run, (Number(cap.value) - spent).toFixed(2), '続ける'), async () => { try { await api('POST', '/api/resume', { project: name, id, maxCostUsd: Number(cap.value) }); } finally { render(); } }),
      h('label', { class: 'inline' }, '新しい上限 $', cap), h('span', { class: 'small muted' }, `使った $${spent.toFixed(2)} を含みます`));
  })() : null;
  const buttons = ex ? ex.actions.filter((a) => btn[a.kind]).map((a, i) => h('button', { class: i || again || more ? '' : 'primary', onclick: btn[a.kind] }, a.label)) : [];
  const act = again || more || buttons.length ? h('div', {}, again, more, buttons.length ? h('div', { class: 'row step-now' }, buttons) : null) : null;
  const done = d.state?.final?.kind === 'done';
  const why = !ex || done || ex.tone === 'wait' && !again ? null : h('details', { class: 'card fold', 'data-key': `why|${id}`, open: true }, h('summary', {}, again ? '残っている項目' : '止まった理由と、いまの状態'), pointList(ex.points, again),
    d.state?.final && !again ? h('p', { class: 'small muted' }, `記録の文: ${d.state.final.reason}: ${d.state.final.detail}`) : null);
  const others = steps.length && !again ? h('section', { class: 'card' }, h('h2', {}, done ? 'さらに続けるなら' : act ? 'ほかの続け方' : '続け方を選ぶ'), h('p', { class: 'small muted' }, '選ぶと、依頼と上限を直してから始められます。'),
    steps.map((n, i) => proposalCard(name, n, `${id}|${i}`, d.pay))) : null;
  return { act, why, steps: others };
}

/** Why a run stopped and how it stands, grouped by what the person needs first (the order comes from src/explain.ts). */
function pointList(points, again) {
  const NAME = { why: again ? '残っている項目' : '止まった理由', state: 'いまの出来', next: '続け方', place: '変更の場所', cost: '費用', detail: '補足' };
  return h('dl', { class: 'points' }, [...new Set(points.map((p) => p.kind))].map((k) => h('div', { class: `p-${k}` }, h('dt', {}, NAME[k]),
    h('dd', {}, points.filter((p) => p.kind === k).map((p) => h('div', {}, p.text.replace(/^(出来の判定|変更の場所): /, '')))))));
}

/** The person's own next run: pick a playbook, write the request, set the cap. */
async function ownNextCard(name, defaultCap, pay) {
  const { playbooks, reviewers } = await api('GET', `/api/playbooks?project=${enc(name)}`);
  const k = `${name}|own`;
  const d = nextDrafts[k] || (nextDrafts[k] = { playbook: playbooks[0] ? playbooks[0].id : '', title: '', request: '', cap: String(defaultCap) });
  const sel = h('select', {}, playbooks.map((b) => h('option', { value: b.id, ...(b.id === d.playbook ? { selected: true } : {}) }, b.name)));
  const sum = h('p', { class: 'small muted' });
  // A whole-project review: the person picks who reads. Everyone is ticked at first.
  const picked = d.reviewers || (d.reviewers = (reviewers || []).map((r) => r.id));
  const team = h('div', {}, h('label', {}, 'レビューする役'),
    (reviewers || []).map((r) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: picked.includes(r.id), onchange: (e) => { d.reviewers = e.target.checked ? [...d.reviewers, r.id] : d.reviewers.filter((x) => x !== r.id); } }), `${r.name}（${r.about}）`)),
    h('p', { class: 'small muted' }, '選んだ役が同時に読みます。待ち時間は一番遅い役の分だけですが、サブスクの5時間枠は短い時間で減ります。2万行ほどのプロジェクトを5役で読むと、費用は $6〜10 ほどの見込みです（推測）。上限は $20 が目安です。依頼が空なら全体を見ます。'));
  const nameField = runNameField(name, d, d.playbook);
  const upd = () => { d.playbook = sel.value; nameField.playbook(sel.value); nameField.el.hidden = sel.value === 'define'; const b = playbooks.find((x) => x.id === sel.value); sum.textContent = b ? b.summary : ''; team.hidden = sel.value !== 'review'; };
  sel.addEventListener('change', upd); upd();
  // Six roles need more than the usual cap; one the person typed stays.
  sel.addEventListener('change', () => { if (!d.capTyped) cap.value = d.cap = String(sel.value === 'review' ? Math.max(20, defaultCap) : defaultCap); });
  const title = h('input', { type: 'text', placeholder: '短い題（例: 設定画面の保存ボタンを直す）', value: d.title });
  title.addEventListener('input', () => { d.title = title.value; });
  const req = h('textarea', { class: 'short', placeholder: '何を、どこで、何は変えずに、どうなれば終わりか' }); req.value = d.request;
  req.addEventListener('input', () => { d.request = req.value; });
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '30', step: '0.5', value: d.cap });
  cap.addEventListener('input', () => { d.cap = cap.value; d.capTyped = true; });
  const start = twoPress('始める', () => payAsk(sel.value === 'define' ? pay.draft : pay.run, cap.value, '実行する'), async (msg) => {
    const r = await api('POST', '/api/next', { project: name, proposal: { playbook: sel.value, title: title.value || pbName(sel.value), request: req.value, maxCostUsd: Number(cap.value), ...nameField.value(), ...(sel.value === 'review' ? { reviewers: d.reviewers } : {}) } });
    delete nextDrafts[k];
    if (r.define) { msg.textContent = '聞き取り役が草案を書いています'; render(); } else location.hash = `#/r/${enc(name)}/${enc(r.id)}`;
  });
  return h('div', { class: 'card' }, h('h2', {}, '自分で決めて始める'),
    h('label', {}, '進め方の型'), sel, sum, team, h('label', {}, '題'), title, h('label', {}, '依頼'), req, nameField.el, h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, start));
}

/** The stop button beside a helper role that is at work. */
const helperStop = (name, what) => h('button', { class: 'quiet', onclick: async (e) => {
  const b = e.currentTarget; b.disabled = true;
  try { await api('POST', '/api/helper-stop', { project: name, what }); b.textContent = '止めています…'; setTimeout(render, 6000); } catch (x) { b.textContent = x.message; }
} }, '止める');

// ---- the project chat ----

const chatDrafts = {};
/** Where the person had scrolled to in a project's chat, and how long it was then. */
const chatPlace = {};
async function chatCard(name, pay) {
  const c = await api('GET', `/api/chat?project=${enc(name)}`);
  const list = h('div', { class: 'chat' });
  for (const [i, e] of c.entries.entries()) {
    const who = e.from === 'person' ? 'あなた' : e.from === 'concierge' ? '窓口役' : '進行役';
    const body = h('div', { class: 'bubble b-' + e.from },
      h('div', { class: 'small muted' }, `${who} ・ ${new Date(e.at).toLocaleString('ja-JP')}${e.costUsd ? ` ・ ${usd(e.costUsd)}` : ''}${e.toRun ? ` ・ ${e.toRun} にも伝えた` : ''}`),
      e.run ? h('a', { href: `#/r/${enc(name)}/${enc(e.run.id)}` }, e.text) : h('div', { class: 'plain' }, e.text));
    if (e.question) body.append(h('div', { class: 'q' }, h('b', {}, e.question.q), h('div', { class: 'row' }, e.question.options.map((o) => h('button', { onclick: () => send(o) }, o)))));
    if (e.proposal) body.append(proposalCard(name, e.proposal, `chat|${i}`, pay, null, true));
    if (e.problems) body.append(h('p', { class: 'small warn' }, '提案は使えませんでした: ' + e.problems.join(' / ')));
    list.append(body);
  }
  if (!c.entries.length) list.append(h('p', { class: 'muted small' }, 'まだ会話はありません。「次はこうしたい」「この指摘はどういう意味？」などを書くと、窓口役が今の状態を読んで答え、必要なら次の実行を提案します。'));
  if (c.thinking) list.append(h('p', { class: 'small muted' }, '窓口役が考えています（数十秒）… ', helperStop(name, 'chat')));
  // The newest message is at the bottom: go there when something new came, otherwise stay where the person was reading.
  const size = c.entries.length + (c.thinking ? 1 : 0);
  requestAnimationFrame(() => { const at = chatPlace[name]; list.scrollTop = at && at.size === size ? at.top : list.scrollHeight; list.addEventListener('scroll', () => { chatPlace[name] = { size, top: list.scrollTop }; }); });
  const box = h('textarea', { class: 'short', placeholder: '窓口役に話す（例: 残りの指摘を直したい / テストを足したい / この失敗はなぜ？）' });
  box.value = chatDrafts[name] || '';
  box.addEventListener('input', () => { chatDrafts[name] = box.value; });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); });
  const toRun = h('input', { type: 'checkbox' });
  const msg = h('span', { class: 'small' });
  async function send(text) {
    const t = (text ?? box.value).trim();
    if (!t) return;
    msg.textContent = '送っています…';
    try { await api('POST', '/api/chat', { project: name, text: t, toRun: toRun.checked }); chatDrafts[name] = ''; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  }
  return h('div', { class: 'card' }, h('h2', {}, 'チャット（窓口役）'),
    h('p', { class: 'small muted' }, '窓口役は安いモデルで、プロジェクトの状態の要約だけを読みます（コードは読まず、コマンドも動かしません）。1回の返事は' + (pay.chat === 'subscription' ? 'サブスクの枠で、最大 $0.30 相当です。' : ' API 利用分で最大 $0.30 です。') + '実行は提案カードから、あなたが2度押しで始めます。⌘+Enter で送れます。'),
    list, box,
    h('div', { class: 'row' }, h('button', { class: 'primary', disabled: c.thinking, onclick: () => send() }, '送る'),
      c.runningRun ? h('label', { class: 'check' }, toRun, `実行中の ${c.runningRun} にも伝える（次の役から仕様の一部として渡ります）`) : null, msg));
}

// ---- project settings and the preflight ----

/** A model of the list, or none: the studio's own choice for that role. A model no longer in the list stays selectable. */
function ownModelSelect(def, value, standard, attrs = {}) {
  const known = !value || def.models.some((m) => m.id === value);
  const s = h('select', attrs, h('option', { value: '' }, `既定（${modelName(standard)}）`), known ? null : h('option', { value }, value),
    Object.keys(VENDOR_JA).map((v) => h('optgroup', { label: VENDOR_JA[v] }, def.models.filter((m) => m.vendor === v).map((m) => h('option', { value: m.id }, m.label)))));
  s.value = value || '';
  return s;
}

/** Which saved combination a project uses. The model selects beside it show, as their default, what that combination says. */
function presetSelect(def, value, selects) {
  const known = !value || def.presets.some((p) => p.id === value);
  const s = h('select', {}, h('option', { value: '' }, '標準（「AI とモデル」の割り当て）'), known ? null : h('option', { value }, '（消えた組み合わせ。選び直してください）'), def.presets.map((p) => h('option', { value: p.id }, p.label)));
  s.value = value || '';
  const show = () => {
    const p = def.presets.find((x) => x.id === s.value) || def;
    for (const [k, el] of Object.entries(selects)) el.options[0].textContent = `組み合わせのまま（${modelName(p.roles[k] ?? p.roles.build)}）`;
  };
  s.addEventListener('change', show); show();
  s.refresh = show; // after unsaved input is put back
  return s;
}

async function settingsCard(name, p, running) {
  const K = `set|${name}|`; // unsaved input is kept under this name across refreshes
  const o = p.project.options;
  const def = await api('GET', '/api/defaults');
  const guard = await api('GET', `/api/project-protect?project=${enc(name)}`);
  const inspect = o.playbook === 'inspect';
  const f = {
    protect: h('textarea', { class: 'short', 'aria-label': '守るファイル', placeholder: '例:\n.github/\nPackage.swift\nsrc/security/**' }),
    build: ownModelSelect(def, o.buildModel, def.roles.build), coder: ownModelSelect(def, o.coderModel, def.roles.coder ?? def.roles.build), audit: ownModelSelect(def, o.auditModel, def.roles.audit),
    cap: h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(o.maxCostUsd) }),
    rounds: h('input', { type: 'number', class: 'narrow', min: '1', max: '10', step: '1', value: String(o.maxRounds) }),
    minutes: h('input', { type: 'number', class: 'narrow', min: '15', max: '240', step: '5', value: String(o.roleMinutes || 45) }),
    single: h('input', { type: 'checkbox', checked: o.singleBuilder }), council: h('input', { type: 'checkbox', checked: o.council !== false }), learn: h('input', { type: 'checkbox', checked: o.learn !== false }),
    specReview: h('input', { type: 'checkbox', checked: o.specReview }), codeReview: h('input', { type: 'checkbox', checked: o.codeReview }),
    allowRead: h('textarea', { class: 'short' }), cmds: h('input', { type: 'text', value: o.requireCmds.join(', ') }),
    vm: h('input', { type: 'text', value: o.vm, placeholder: '例: studio-dev（空なら VM なし）' }), vmNote: h('textarea', { class: 'short', placeholder: 'VM に入っているもの（役に伝えます）' }),
    screen: h('select', {}, h('option', { value: '', selected: !o.screen }, 'VM の中（VM の名前を書いたとき。無人でも動く）'), h('option', { value: 'agent-screen', selected: o.screen === 'agent-screen' }, 'Agent Screen（軽い。Swift など標準部品のアプリ向け）')),
    buildCmd: h('input', { type: 'text', value: o.buildCmd || '', placeholder: '例: scripts/build_app.sh' }),
    testCmd: h('input', { type: 'text', value: o.testCmd || '', placeholder: '例: swift test --no-parallel（元の版で1回だけ回して全役に渡します）' }),
    hostTests: h('input', { type: 'checkbox', checked: !!o.hostTests }),
  };
  f.preset = presetSelect(def, o.preset, { build: f.build, coder: f.coder, audit: f.audit });
  let guardList = guard.list.join('\n'); f.protect.value = guardList;
  const misses = h('p', { class: 'small warn' });
  const showMisses = (l) => { misses.textContent = l.length ? `いまの作業フォルダに当たるファイルが無い行があります（書き間違いなら、守られません）: ${l.join('、')}` : ''; misses.hidden = !l.length; };
  showMisses(guard.unmatched);
  f.allowRead.value = o.allowRead.join('\n'); f.vmNote.value = o.vmNote || '';
  const kits = (def.toolkits || []).map((k) => ({ name: k.name, box: h('input', { type: 'checkbox', checked: (o.toolkits || []).includes(k.name) }), detail: k.detail }));
  // Approved skills of the library, switched on per project; one that lost its approval stays listed so it can be taken out.
  const on = o.skills || { build: [], audit: [] };
  const lost = [...new Set([...on.build, ...on.audit])].filter((n) => !(def.skills || []).some((s) => s.name === n)).map((n) => ({ name: n, description: '承認されていないか、もうありません。外してください。' }));
  const skills = [...(def.skills || []), ...lost].map((s) => ({ ...s, build: h('input', { type: 'checkbox', checked: on.build.includes(s.name) }), audit: h('input', { type: 'checkbox', checked: on.audit.includes(s.name) }) }));
  for (const [k, el] of Object.entries(f)) el.dataset.keep = K + k;
  for (const k of kits) k.box.dataset.keep = `${K}kit|${k.name}`;
  for (const s of skills) { s.build.dataset.keep = `${K}skill|b|${s.name}`; s.audit.dataset.keep = `${K}skill|a|${s.name}`; }
  const msg = h('span', { class: 'small', role: 'status' });
  const unsaved = h('span', { class: 'small warn', 'data-unsaved': K, hidden: true }, '保存していない変更があります ', h('button', { class: 'quiet', onclick: () => { dropKept(K); render(); } }, '変更をやめる'));
  const save = h('button', { class: 'primary', disabled: running }, '設定を保存');
  save.addEventListener('click', async () => {
    msg.textContent = '保存しています…'; msg.className = 'small';
    try {
      await api('POST', '/api/project-options', { project: name, options: {
        preset: f.preset.value, buildModel: f.build.value.trim(), coderModel: f.coder.value.trim(), auditModel: f.audit.value.trim(), maxCostUsd: Number(f.cap.value), maxRounds: Number(f.rounds.value), roleMinutes: Number(f.minutes.value),
        singleBuilder: f.single.checked, council: f.council.checked, learn: f.learn.checked, specReview: f.specReview.checked, codeReview: f.codeReview.checked,
        allowRead: f.allowRead.value.split('\n').map((x) => x.trim()).filter(Boolean), requireCmds: f.cmds.value.split(',').map((x) => x.trim()).filter(Boolean),
        toolkits: kits.filter((k) => k.box.checked).map((k) => k.name), vm: f.vm.value.trim(), vmNote: f.vmNote.value, screen: f.screen.value, buildCmd: f.buildCmd.value.trim(), testCmd: f.testCmd.value.trim(), hostTests: f.hostTests.checked,
        ...(f.protect.value === guardList ? {} : { protect: f.protect.value.split('\n') }),
        skills: { build: skills.filter((s) => s.build.checked).map((s) => s.name), audit: skills.filter((s) => s.audit.checked).map((s) => s.name) },
      } });
      dropKept(K); unsaved.hidden = true;
      const now = await api('GET', `/api/project-protect?project=${enc(name)}`);
      guardList = now.list.join('\n'); showMisses(now.unmatched);
      msg.textContent = '保存しました。次の実行から使います。守るファイル、役の持ち時間、テストの流し方は、途中の実行を再開したときにも効きます。';
    } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  });
  const pf = await api('GET', `/api/preflight?project=${enc(name)}`).catch(() => null);
  const pfBox = [h('h2', {}, '事前確認（閉じ込めの確認）'),
    h('p', { class: 'small muted' }, '今の設定で、役が作業フォルダの外を読めないこと、中では書けること、道具の組でビルドできることを、本番の役を動かさずに確かめます。Haiku で数セント、道具の組があると数分かかります。'),
    twoPress('事前確認だけ行う', p.pay.run === 'subscription' ? 'サブスクの枠を少し使って確かめる' : 'API 利用分で数セント使って確かめる', async (m) => { await api('POST', '/api/preflight', { project: name }); m.textContent = '始めました'; render(); }),
    pf && pf.running ? h('p', { class: 'small' }, '確かめています… ', helperStop(name, 'preflight')) : null,
    pf && pf.ok === true ? h('p', { class: 'ok' }, '通りました（PREFLIGHT OK）') : null,
    pf && pf.failed && pf.failed.length ? h('ul', { class: 'warn' }, pf.failed.map((x) => h('li', {}, x.ja))) : null,
    pf && pf.log ? h('details', { 'data-key': `pf|${name}` }, h('summary', { class: 'small' }, '確認の出力'), h('pre', {}, pf.log)) : null];
  return h('div', { class: 'settings' },
    running ? h('p', { class: 'small warn' }, '実行中は保存できません（実行中の回は始めたときの設定で動きます）。') : null,
    h('div', { class: 'card' }, h('h2', {}, 'モデル'),
    h('label', {}, 'モデルの組み合わせ'), f.preset,
    h('p', { class: 'small muted' }, '組み合わせは', h('a', { href: '#/ai' }, '「AI とモデル」'), 'で保存できます。支払い方も組み合わせに従います。下で役のモデルを選ぶと、その役だけ組み合わせより優先します。'),
    h('div', { class: 'two' }, h('div', {}, h('label', {}, inspect ? '点検役のモデル' : '設計（作る役）のモデル'), f.build), h('div', {}, h('label', {}, 'コーディングのモデル'), f.coder)),
    h('label', {}, inspect ? '確認役・監査のモデル' : '監査のモデル'), f.audit),
    h('div', { class: 'card' }, h('h2', {}, '進め方'),
    inspect ? null : h('label', { class: 'check' }, f.single, '1人で作る（オフ: 設計 → コーディング → 独立レビュー → 修正）'),
    inspect ? null : h('label', { class: 'check' }, f.council, '行き詰まったら評議会を開く'),
    inspect ? null : h('label', { class: 'check' }, f.specReview, '開始前に仕様レビュー'), inspect ? null : h('label', { class: 'check' }, f.codeReview, '監査のあとにもコードレビュー（1人で作るときは監査の前）'),
    h('label', { class: 'check' }, f.learn, '実行のあとで学びをまとめる（ほかのプロジェクトの実行にも使われます。試しの実行ではオフに）')),
    h('div', { class: 'card' }, h('h2', {}, '上限'),
    h('div', { class: 'row' }, h('span', {}, '費用の上限（既定）$'), f.cap, h('span', {}, '巡数の上限'), f.rounds, h('span', {}, '役の持ち時間（分）'), f.minutes),
    h('p', { class: 'small muted' }, '持ち時間は、役が1回に動ける長さです。時間切れになった役は、次は2倍の時間で動きます。テストやビルドに10分以上かかるなら、90分ほどに延ばしてください。再開した実行にも、今の値を使います。')),
    h('div', { class: 'card' }, h('h2', {}, '道具の組'),
    ...kits.map((k) => h('label', { class: 'check' }, k.box, k.detail))),
    h('div', { class: 'card' }, h('h2', {}, 'スキル'),
    skills.length && !on.build.length && !on.audit.length ? h('p', { class: 'small warn' }, 'いまは、どのスキルも渡していません。使わせたいスキルに、役ごとに印を付けてください。') : null, skills.length
      ? h('table', {}, h('tr', {}, h('th', {}, '名前'), h('th', {}, '作る役'), h('th', {}, '監査役')), skills.map((s) => h('tr', {}, h('td', {}, h('b', {}, s.name), h('div', { class: 'small muted clamp' }, s.description)), h('td', {}, s.build), h('td', {}, s.audit))))
      : h('p', { class: 'small muted' }, '使えるスキルはまだありません。', h('a', { href: '#/skills' }, 'スキルの画面'), 'で取り込んで承認すると、ここで選べます。')),
    h('div', { class: 'card' }, h('h2', {}, 'ファイルの守り'),
    h('label', {}, '守るファイル（役に変えさせないもの。1行に1つ）'), f.protect, chooseButton(f.protect, { kind: 'any', message: '役に変えさせないファイルかフォルダを選んでください', start: p.workdir, put: (r, v) => addLine({ path: inside(p.workdir, r) }, v) }), misses,
    guard.builtIn ? h('p', { class: 'small' }, 'studio の写しなので、閉じ込め・事前確認・判定・監査に関わるファイルを、はじめから入れてあります。') : null,
    h('p', { class: 'small muted' }, '作業フォルダからの場所で書きます。フォルダを書くと、その中の全部です。* と ** も使えます。役がここを変えても、コミットの前に必ず元へ戻し、変えようとした内容は実行の画面に出します。採用するかは、あなたが決められます。git が無視しているファイルには効きません。'),
    h('label', {}, '読み取り専用で見せるフォルダ（1行に1つ）'), f.allowRead, chooseButton(f.allowRead, { kind: 'any', message: '役に読み取り専用で見せるフォルダを選んでください', start: ' ', put: addLine })),
    h('div', { class: 'card' }, h('h2', {}, 'テストとアプリ'),
    h('label', {}, 'テストのコマンド'), f.testCmd,
    h('label', { class: 'check' }, f.hostTests, 'studio がこの Mac でテストを流し、結果を役に渡す（役の閉じ込めの中では動かないテストがあるとき。ネットと、あなたのファイルは閉じたまま、空のホームで動きます）'),
    h('label', {}, 'アプリを作るコマンド'), h('div', { class: 'row field-row' }, f.buildCmd, chooseButton(f.buildCmd, { kind: 'file', message: 'アプリを作るスクリプトを選んでください', start: p.workdir, put: (r) => inside(p.workdir, r) })),
    h('p', { class: 'small muted' }, '書いておくと、実行が終わったあと、採用した版の写しで studio がこのコマンドを動かし、できたアプリの場所を実行の画面に出します。ネットと、あなたのファイルは閉じたままです。/Applications には入れません。'),
    h('label', {}, '事前確認で動くことを確かめるコマンド（カンマ区切り）'), f.cmds),
    h('div', { class: 'card' }, h('h2', {}, '画面の確認'),
    h('label', {}, 'アプリの画面を確かめる場所'), f.screen,
    h('p', { class: 'small muted' }, 'Agent Screen は、この Mac の仮想の画面にアプリを出します。マウスは取りません。画面がロックされている間は使えません。Kivy やゲームなど、自前で描くアプリは VM を選んでください。'),
    h('label', {}, 'VM（画面とテストの確認用）'), f.vm, h('p', { class: 'small muted' }, 'まだ無ければ、', h('a', { href: '#/vms' }, 'VM を作る画面を開く'), '。作った VM の名前を、ここに入れます。'),
    h('label', {}, 'VM の説明'), f.vmNote),
    h('div', { class: 'row save-bar' }, save, unsaved, msg),
    h('div', { class: 'card' }, pfBox));
}

// ---- earlier conversations (Claude Code / Codex) and the interviewer's draft ----

const historySource = {};
async function historyCard(name) {
  const src = historySource[name] || '';
  const t = await api('GET', `/api/transcripts?project=${enc(name)}${src ? `&source=${enc(src)}` : ''}`);
  const hs = await api('GET', `/api/history?project=${enc(name)}`);
  const srcIn = h('input', { type: 'text', value: t.source || src, placeholder: '元のフォルダ（例: /Users/you/Projects/App）' });
  const find = h('button', { onclick: () => { historySource[name] = srcIn.value.trim(); render(); } }, '会話を探す');
  const boxes = t.items.map((x) => ({ x, box: h('input', { type: 'checkbox' }) }));
  const table = boxes.length ? h('table', {}, h('tr', {}, h('th'), h('th', {}, '道具'), h('th', {}, '最初の依頼'), h('th', {}, '更新'), h('th', { class: 'num' }, '大きさ')),
    boxes.map(({ x, box }) => h('tr', {}, h('td', {}, box), h('td', {}, x.kind === 'claude' ? 'Claude Code' : 'Codex'), h('td', { class: 'small' }, x.title), h('td', { class: 'small' }, new Date(x.modified).toLocaleDateString('ja-JP')), h('td', { class: 'num small' }, `${Math.round(x.bytes / 1024)} KB`))))
    : h('p', { class: 'small muted' }, t.source ? 'このフォルダの会話は見つかりませんでした。' : '取り込んだフォルダでないときは、元のフォルダを書いて探してください。');
  const go = twoPress('選んだ会話を要約する', '最大 $1（サブスクなら相当額）で要約する', async (m) => {
    const items = boxes.filter((b) => b.box.checked).map((b) => ({ kind: b.x.kind, id: b.x.id }));
    await api('POST', '/api/transcripts-import', { project: name, source: srcIn.value.trim(), items });
    m.textContent = '要約しています'; render();
  });
  const HK = `hist|${name}|${hashOf(hs.draft || '')}`; // an edit belongs to the draft it was made on
  const draft = h('textarea', { 'data-keep': HK }); draft.value = hs.draft || '';
  const approve = h('button', { class: 'primary', onclick: async () => { try { await api('POST', '/api/history-approve', { project: name, text: draft.value }); dropKept(HK); render(); } catch (e) { alertMsg.textContent = e.message; } } }, 'この内容でプロジェクトの経緯にする');
  const alertMsg = h('span', { class: 'err' });
  const meta = hs.meta ? JSON.parse(hs.meta) : null;
  return h('details', { class: 'card', 'data-key': `history|${name}`, ...(hs.running || hs.draft && !hs.approved ? { open: true } : {}) }, h('summary', {}, `以前の会話の取り込み（Claude Code / Codex）${hs.approved ? ' ・ 経緯あり' : ''}`),
    h('p', { class: 'small muted' }, '選んだ会話だけを、進行役が文字だけ写し（道具の操作と出力は除き、鍵らしい文字は伏せます）、要約役が「決まったこと・好み・未決・つまずき」を引用つきで抜き出します。あなたが直して承認したものだけが、窓口役と次の実行に渡ります。元の会話ファイルは読むだけで変えません。'),
    h('div', { class: 'row field-row' }, srcIn, chooseButton(srcIn, { message: '会話をした元のフォルダを選んでください' }), find), table, boxes.length ? go : null,
    hs.running ? h('p', { class: 'small' }, '要約役が読んでいます… ', helperStop(name, 'history')) : null,
    meta && meta.problems && meta.problems.length ? h('p', { class: 'warn small' }, meta.problems.join(' / ')) : null,
    hs.draft ? h('div', {}, h('h3', {}, '要約の草案（直してから承認できます）'), draft, h('div', { class: 'row' }, approve, alertMsg)) : null,
    hs.approved ? h('div', {}, h('h3', {}, '承認したプロジェクトの経緯'), markdown(hs.approved)) : null);
}

async function defineCard(name) {
  const d = await api('GET', `/api/define?project=${enc(name)}`);
  if (!d.running && !d.spec && !d.meta) return null;
  if (d.running) return h('div', { class: 'card ask' }, h('h2', {}, '案件定義'), h('p', {}, '聞き取り役が仕様と合格基準の草案を書いています（数分）… ', helperStop(name, 'define')), d.log ? h('pre', {}, d.log) : null);
  const DK = `def|${name}|${hashOf((d.spec || '') + (d.criteria || ''))}|`;
  const spec = h('textarea', { 'data-keep': `${DK}spec` }); spec.value = d.spec || '';
  const crit = h('textarea', { 'data-keep': `${DK}crit` }); crit.value = d.criteria || '';
  const meta = d.meta ? JSON.parse(d.meta) : null;
  let qs = [];
  try { qs = d.questions ? JSON.parse(d.questions).questions || [] : []; } catch { /* shown as text below */ }
  const msg = h('span', { class: 'small' });
  const approve = h('button', { class: 'primary', onclick: async () => {
    try { await api('POST', '/api/define-approve', { project: name, spec: spec.value, criteria: crit.value }); dropKept(DK); msg.textContent = '承認しました。'; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  } }, 'この仕様と合格基準を承認する');
  return h('div', { class: 'card ask' }, h('h2', {}, '案件定義の草案'),
    h('p', { class: 'small muted' }, '聞き取り役の草案です。（仮）と書いた所は、聞き取り役が仮に決めた点です。直してから承認すると、このプロジェクトの仕様と合格基準になり、「新規構築」で作れるようになります。'),
    meta && meta.problems && meta.problems.length ? h('p', { class: 'warn small' }, meta.problems.join(' / ')) : null,
    qs.length ? h('div', {}, h('h3', {}, '聞き取り役からの確認'), h('ul', {}, qs.map((q) => h('li', {}, h('b', {}, q.q), ` 選択肢: ${(q.options || []).join(' / ')}`, q.why ? h('div', { class: 'small muted' }, q.why) : null))),
      h('p', { class: 'small muted' }, '答えは仕様の文に直接書き込んでください。チャットで窓口役に相談することもできます。')) : null,
    h('h3', {}, '仕様'), spec, h('h3', {}, '合格基準（JSON）'), crit, h('div', { class: 'row' }, approve, msg));
}

// ---- import a folder ----

async function importView(show) {
  const def = await api('GET', '/api/defaults');
  const src = h('input', { type: 'text', placeholder: '/Users/you/Projects/App' });
  const name = h('input', { type: 'text', placeholder: '英小文字・数字・ハイフン（例: app）' });
  const req = h('textarea', { class: 'short', placeholder: '任意。最初の点検で見てほしいこと（空なら全体を点検）' });
  const title = h('input', { type: 'text', maxlength: '60', placeholder: '任意。画面に出す名前（日本語可、あとから変えられます）' });
  const folder = h('input', { type: 'text', placeholder: `任意。写しを置く場所（絶対パス、新しいか空のフォルダ）。空なら ${def.workBase}/<名前>` });
  const inPlace = h('input', { type: 'checkbox' });
  inPlace.addEventListener('change', () => { folder.disabled = inPlace.checked; go.textContent = inPlace.checked ? 'このフォルダで登録する' : '写して登録する'; });
  const kits = (def.toolkits || []).map((k) => ({ name: k.name, box: h('input', { type: 'checkbox' }), detail: k.detail }));
  const info = h('div', { class: 'small' });
  const check = h('button', { onclick: async () => {
    info.textContent = '確かめています…'; info.className = 'small';
    try {
      const r = await api('GET', `/api/import-check?source=${enc(src.value.trim())}`);
      if (!name.value) name.value = r.path.split('/').pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      info.textContent = r.git ? `git のフォルダです。履歴ごと写し、元へのつながり（リモート）は外します。${r.uncommitted ? `未コミットの変更 ${r.uncommitted} 件は写りません（先にコミットしてください）。` : ''}` : `git ではないフォルダです。キャッシュとビルドの出力を除いて写します（約 ${Math.round(r.bytes / 1024 / 1024)} MB）。${r.tooBig ? ' 大きすぎるため写せません。' : ''}`;
    } catch (e) { info.textContent = e.message; info.className = 'err'; }
  } }, '確かめる');
  const msg = h('p', { class: 'small' });
  const go = h('button', { class: 'primary', onclick: async () => {
    go.disabled = true; msg.textContent = inPlace.checked ? '登録しています…' : '写しています（大きいフォルダは数分）…'; msg.className = 'small';
    try {
      const r = await api('POST', '/api/import', { name: name.value.trim(), title: title.value, folder: inPlace.checked ? '' : folder.value.trim(), inPlace: inPlace.checked, source: src.value.trim(), request: req.value, options: { toolkits: kits.filter((k) => k.box.checked).map((k) => k.name) } });
      location.hash = `#/p/${enc(r.project.name)}`;
    } catch (e) { msg.textContent = e.message; msg.className = 'err'; go.disabled = false; }
  } }, '写して登録する');
  show(crumbs(['フォルダを取り込む']), h('h1', {}, '既存のフォルダを取り込む'),
    h('p', { class: 'small muted' }, `元のフォルダは読むだけで変えません。写しは ${def.workBase}/<名前>（または指定した場所）に置き、役はその写しだけで作業します。登録すると、点検・小さな修正・リファクタリング・テスト追加・構成整理・診断を始められます。`),
    h('div', { class: 'card' }, h('label', {}, '元のフォルダ'), h('div', { class: 'row field-row' }, src, chooseButton(src, { message: '取り込むフォルダを選んでください' }), check), info, h('label', {}, '名前（フォルダと記録の名前。あとから変えられません）'), name, h('label', {}, '表示名'), title, h('label', { class: 'check' }, inPlace, '写さずに、このフォルダで直接作業する（実行の前に git の状態を確かめ、今のブランチにコミットを積みます。登録したあと「実行する」で、実行ごとに専用のブランチを作る設定にもできます）'), h('label', {}, '写しを置く場所'), h('div', { class: 'row field-row' }, folder, chooseButton(folder, { message: '写しを置く空のフォルダを選んでください（新しく作ることもできます）' })), h('label', {}, '最初の点検で見てほしいこと'), req,
      h('label', {}, '道具の組'), ...kits.map((k) => h('label', { class: 'check' }, k.box, k.detail)), go, msg));
  return 0;
}

// ---- VMs ----

const vmLogsOpen = new Set();
async function vmsView(show) {
  const v = await api('GET', '/api/vms');
  const KIND_JA = { golden: '元の VM', project: 'プロジェクト用', leftover: '消し残り', temp: '実行中の使い捨て', other: 'その他' };
  if (!v.available) {
    show(crumbs(['VM']), h('h1', {}, 'VM'), h('div', { class: 'card' }, h('p', {}, 'Tart がまだ入っていません。最初の1回だけ、ターミナルで scripts/vm-setup.sh を実行してください（元の VM も作ります）。')));
    return 0;
  }
  const rows = v.vms.map((r) => h('tr', {},
    h('td', {}, r.name), h('td', {}, KIND_JA[r.kind] || r.kind, r.usedBy.length ? h('div', { class: 'small muted' }, r.usedBy.join(', ')) : null), h('td', {}, r.state), h('td', { class: 'num' }, r.sizeGb === null ? '-' : `${r.sizeGb} GB`),
    h('td', {}, r.kind === 'leftover' ? twoPress('消す', `${r.name} を消す（元に戻せません）`, async () => { await api('POST', '/api/vm-delete', { name: r.name }); render(); }) : null)));
  const name = h('input', { type: 'text', placeholder: '例: studio-dev' });
  const recipe = h('select', {}, v.recipes.map((r) => h('option', { value: r.id }, r.label)));
  const detail = h('p', { class: 'small muted' });
  const project = h('select', {}, h('option', { value: '' }, '選んでください'), (v.projects || []).map((n) => h('option', { value: n }, n)));
  const forProject = h('div', {}, h('label', {}, 'プロジェクト'), project);
  const upd = () => { const r = v.recipes.find((x) => x.id === recipe.value) || {}; detail.textContent = r.detail || ''; forProject.hidden = !r.project; };
  recipe.addEventListener('change', upd); upd();
  const reuse = h('input', { type: 'checkbox' });
  const make = twoPress('作る', '作る（元の VM を写して入れます。数分〜30分）', async () => { await api('POST', '/api/vm-prepare', { name: name.value.trim(), recipe: recipe.value, reuse: reuse.checked, project: forProject.hidden ? '' : project.value }); vmLogsOpen.add(name.value.trim()); render(); });
  const logs = [];
  for (const n of new Set([...Object.keys(v.jobs || {}), ...vmLogsOpen])) {
    const l = await api('GET', `/api/vm-log?name=${enc(n)}`).catch(() => null);
    if (l && l.log !== null) logs.push(h('div', {}, h('h3', {}, `${n} の準備${l.running ? '（実行中）' : ''}`), h('pre', {}, l.log)));
  }
  show(crumbs(['VM']), h('h1', {}, 'VM'),
    h('div', { class: 'card' }, h('h2', {}, '今ある VM'), v.error ? h('p', { class: 'err' }, v.error) : null,
      h('table', {}, h('tr', {}, h('th', {}, '名前'), h('th', {}, '種類'), h('th', {}, '状態'), h('th', { class: 'num' }, '大きさ'), h('th')), rows),
      h('p', { class: 'small muted' }, `消せるのは、実行が途中で切れて残った使い捨ての写し（tmp-studio-…、停止中）だけです。${v.anyRunGoing ? '今は実行中の回があるため消せません。' : ''}`)),
    h('div', { class: 'card' }, h('h2', {}, 'プロジェクト用の VM を作る'), h('label', {}, '名前'), name, h('label', {}, '中身'), recipe, detail, forProject,
      h('label', { class: 'check' }, reuse, '同じ名前の VM があれば、その中で入れ直す'), make,
      h('p', { class: 'small muted' }, '準備の間だけネットを開け、終わったら閉じて確かめます。役が使うのは、この VM の使い捨ての写しで、ネットはありません。')),
    ...logs);
  return Object.values(v.jobs || {}).some(Boolean) ? 5000 : 0;
}

// ---- the studio's own version ----

async function versionBanner() {
  const el = document.getElementById('banner');
  if (!el) return;
  const [v, n] = await Promise.all([api('GET', '/api/version').catch(() => null), api('GET', '/api/models-news').catch(() => null)]);
  if (n && (!n.at || Date.now() - Date.parse(n.at) > 86400000)) api('POST', '/api/models-check', { auto: true }).catch(() => null);
  const news = n && (n.draft ? '新しいモデルの一覧の下書きができています。' : n.fresh.length ? `新しいモデルが出ています: ${n.fresh.map((f) => f.id).join('、')}。` : '');
  el.replaceChildren(...(news && !location.hash.startsWith('#/ai') ? [h('div', { class: 'banner' }, news, h('a', { href: '#/ai' }, '「AI とモデル」で確かめる'))] : []), ...(v && v.changed ? [h('div', { class: 'banner' }, '進行役のコードが更新されました（git pull のあと）。画面と動きを新しくするには、ターミナルで studio serve を止めて起動し直してください。実行中の回はそのまま続きます。')] : []));
}

// ---- the project's name (the folder name stays; only the name shown changes) ----

const titleDrafts = {};
function titleBox(name, p) {
  const shown = titleOf(p);
  const box = h('div', { class: 'row title-box' });
  if (!p.managed) { box.append(h('h1', {}, name)); return box; }
  const edit = () => { titleDrafts[name] = shown; render(); };
  if (titleDrafts[name] === undefined) {
    box.append(h('h1', {}, shown), ...(shown !== name ? [h('span', { class: 'small muted' }, `（${name}）`)] : []), h('button', { class: 'quiet', onclick: edit }, '名前を変える'));
    return box;
  }
  const input = h('input', { type: 'text', maxlength: '60', value: titleDrafts[name] });
  input.addEventListener('input', () => { titleDrafts[name] = input.value; });
  const msg = h('span', { class: 'small' });
  const save = async () => {
    try { await api('POST', '/api/project-title', { project: name, title: input.value }); delete titleDrafts[name]; render(); renderSide(); }
    catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const cancel = () => { delete titleDrafts[name]; render(); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel(); });
  box.append(input, h('button', { class: 'primary', onclick: save }, '保存'), h('button', { onclick: cancel }, 'やめる'), msg,
    h('div', { class: 'small muted' }, `画面に出す名前だけが変わります。フォルダ、記録、実行の番号は「${name}」のままです。`));
  setTimeout(() => { if (document.activeElement === document.body) input.focus(); }, 0);
  return box;
}

// ---- a project in the person's own folder: its git state before anything commits there ----

async function gitCard(name) {
  const g = await api('GET', `/api/git-check?project=${enc(name)}`);
  if (!g.inPlace) return null;
  const c = g.check;
  const msg = h('span', { class: 'small' });
  const own = h('input', { type: 'checkbox', checked: g.ownBranch, onchange: async () => {
    try { await api('POST', '/api/project-options', { project: name, options: { ownBranch: own.checked } }); render(); } catch (e) { own.checked = g.ownBranch; msg.textContent = e.message; msg.className = 'err'; }
  } });
  const files = (title, list) => list.length ? h('details', { 'data-key': `git|${name}|${title}` }, h('summary', { class: 'small' }, `${title}（${list.length} 件）`),
    h('pre', {}, list.slice(0, 200).join('\n') + (list.length > 200 ? `\n…ほか ${list.length - 200} 件` : ''))) : null;
  const accept = c.confirm.length && !c.blocking.length && !g.accepted ? h('button', { class: 'primary', onclick: async () => {
    try { await api('POST', '/api/git-ack', { project: name, fingerprint: c.fingerprint }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  } }, `この状態で始めてよい（${c.confirm.length} 件を確認）`) : null;
  const head = c.repo ? [c.branch ? `ブランチ ${c.branch}` : 'ブランチなし', c.head ? `最新 ${c.head.slice(0, 8)}` : 'コミットなし', c.upstream ? `追跡先 ${c.upstream}${c.behind || c.ahead ? `（${c.ahead ? `${c.ahead} 件先行` : ''}${c.ahead && c.behind ? '、' : ''}${c.behind ? `${c.behind} 件遅れ` : ''}）` : ''}` : null].filter(Boolean).join(' ・ ') : 'git のリポジトリではありません';
  const ok = !c.blocking.length && (!c.confirm.length || g.accepted);
  return h('div', { class: `card ${ok ? '' : 'ask'}` },
    h('div', { class: 'row spread' }, h('h2', {}, '作業フォルダの git'), h('button', { class: 'quiet', onclick: () => render() }, '確かめ直す')),
    h('p', { class: 'small muted' }, `${g.workdir} を写さずに使っています。コードを変える実行は、始める前と区切りごとにこのフォルダへコミットし、後退した巡は戻します（戻す前に、studio が作っていない変更は refs/studio/kept/ に残します）。実行中はこのフォルダで作業したり、ブランチを切り替えたりしないでください。`),
    h('label', { class: 'check' }, own, 'コードを変える実行は、専用のブランチ（studio/<実行の名前>）を作って作業する（次の実行から。点検と全体レビューでは作りません）'),
    h('p', { class: 'small' }, head),
    c.blocking.length ? h('div', {}, h('p', { class: 'err' }, '始められません:'), h('ul', {}, c.blocking.map((x) => h('li', { class: 'err' }, x)))) : null,
    c.confirm.length ? h('div', {}, h('p', { class: g.accepted ? 'small muted' : 'warn' }, g.accepted ? '次のことは確認済みです:' : '始める前に確認してください:'), h('ul', {}, c.confirm.map((x) => h('li', { class: 'small' }, x)))) : null,
    c.info.length ? h('ul', {}, c.info.map((x) => h('li', { class: 'small muted' }, x))) : null,
    files('未コミットの変更', c.changed), files('まだ追加していないファイル', c.untracked),
    ok && !c.confirm.length ? h('p', { class: 'small ok' }, '問題ありません。このまま始められます。') : null,
    h('div', { class: 'row' }, accept, msg));
}
