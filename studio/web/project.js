// AttractorStudio GUI, part 5: one project's page, in three tabs. "いま" is what a person watching needs, "次を始める"
// holds every way to start a run, "設定" the rest. Uses the helpers of the other files. No innerHTML.
'use strict';

const PROJECT_TABS = [['', 'いま'], ['start', '次を始める'], ['settings', '設定と取り込み']];
/** What the person typed for the next build, kept across the page's automatic refresh. */
const buildRequests = {};
const caps = {};

function tabs(base, items, current) {
  return h('nav', { class: 'tabs', 'aria-label': 'この画面の中の切り替え' }, items.map(([id, label, count]) =>
    h('a', { href: base + (id ? '/' + id : ''), class: id === current ? 'cur' : null, 'aria-current': id === current ? 'page' : null }, label, count ? h('span', { class: 'count' }, String(count)) : null)));
}

async function projectView(show, name, tab = '') {
  const { projects } = await api('GET', '/api/projects');
  const p = projects.find((x) => x.name === name);
  if (!p) return show(h('p', {}, 'このプロジェクトは、いまの一覧にありません。アーカイブしたものは ', h('a', { href: '#/archive' }, 'アーカイブの画面'), ' にあります。'));
  const base = `#/p/${enc(name)}`;
  const head = [
    h('div', { class: 'row spread' }, h('div', { class: 'row grow' }, tile(p, 'big'), titleBox(name, p)),
      h('div', { class: 'row' }, h('button', { class: 'quiet', 'aria-expanded': String(lookOpen === name), onclick: () => { lookOpen = lookOpen === name ? null : name; render(); } }, icon('palette'), '色とアイコン'), pinButton(p))),
    h('div', { class: 'small muted path' }, p.workdir),
    lookOpen === name ? lookEditor(p) : null,
    p.managed ? tabs(base, PROJECT_TABS.map(([id, label]) => [id, label, id === '' ? p.attention.length : 0]), tab) : null,
    flash ? h('p', { class: 'warn' }, flash) : null,
  ];
  flash = null;
  const running = p.runs.find(atWork);
  const body = !p.managed || tab === '' ? await projectNow(name, p, running) : tab === 'start' ? await projectStart(name, p, !!running) : [await settingsCard(name, p, !!running), await projectRulesCard(name), await historyCard(name), leaveCard(name)];
  if (!p.managed) body.push(leaveCard(name)); // started from the command line: it has no settings page
  show(head, body);
  return running || p.define === 'running' ? 5000 : 10000;
}

async function projectNow(name, p, running) {
  const [gitBox, defineBox, chatBox, nodeBox] = p.managed ? await Promise.all([gitCard(name), defineCard(name), chatCard(name, p.pay), running ? null : nodeCard(name)]) : [];
  const waiting = p.attention.filter((a) => a.kind !== 'draft'); // the draft itself is on this page
  const table = h('table', {},
    h('tr', {}, h('th', {}, '実行'), h('th', {}, '状態'), h('th', {}, '合格数の推移'), h('th', { class: 'num' }, '費用'), h('th', {}, '最終更新')),
    p.runs.map((r) => h('tr', {},
      h('td', {}, h('a', { href: `#/r/${enc(name)}/${enc(r.id)}` }, r.id)), h('td', {}, stateWord(r.situation)),
      h('td', {}, r.passHistory.join(' → ') + (r.criteria ? ` / ${r.criteria}` : '')), h('td', { class: 'num' }, `${usd(r.costUsd)} / ${usd(r.maxCostUsd)}`), h('td', {}, ago(r.lastActivity)))));
  return [
    waiting.length ? h('div', { class: 'lines' }, waiting.map((a, i) => attentionRow(p, a, false, i === 0))) : null,
    running ? h('div', { class: 'lines' }, runningRow(p, running)) : p.managed && p.define !== 'running' ? h('div', { class: 'row spread idle' }, h('span', { class: 'muted' }, 'いま動いている実行はありません。'), h('a', { class: waiting.length ? 'button' : 'primary', href: `#/p/${enc(name)}/start` }, '次を始める')) : null,
    nodeBox, gitBox, defineBox, chatBox,
    h('div', { class: 'card' }, h('h2', {}, '実行の履歴'), p.runs.length ? table : h('p', { class: 'muted' }, 'まだ実行していません。')),
  ];
}

/** A Node project whose roles would find no Node: nothing could be tested, and the audit could not end. */
async function nodeCard(name) {
  const { missing } = await api('GET', `/api/project-node?project=${enc(name)}`).catch(() => ({ missing: null }));
  if (!missing) return null;
  const msg = h('span', { class: 'small', role: 'status' });
  return h('div', { class: 'card' }, h('h2', {}, '役が Node を使えません'),
    h('p', {}, 'このプロジェクトは Node で動きますが、いまの設定では、役からこの Mac の Node が見えません。このままだと、役も監査役もテストを1つも流せず、監査が終わりません。'),
    h('p', { class: 'small muted' }, `押すと、次のフォルダだけを読み取り専用で役に見せます（書き込みはできません）: ${missing}`),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
      try { await api('POST', '/api/project-node', { project: name }); flash = 'Node を使えるようにしました。次の実行と、再開した実行から効きます。'; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
    } }, 'Node を使えるようにする'), msg));
}

/** Every way to start: what follows from the last run, the project's own specification, or a playbook of one's choice. */
async function projectStart(name, p, running) {
  const o = p.project.options;
  const last = p.runs[0];
  const [t, next, own, gitBox] = await Promise.all([
    api('GET', `/api/team?project=${enc(name)}`),
    last && !running ? api('GET', `/api/next-steps?project=${enc(name)}&id=${enc(last.id)}`).catch(() => ({ steps: [] })) : { steps: [] },
    ownNextCard(name, o.maxCostUsd, p.pay), gitCard(name)]);
  const wait = running ? h('p', { class: 'warn' }, '実行中の回があるため、終わるか停止するまで始められません。') : t.running ? h('p', { class: 'warn' }, '振り分け役の提案が終わるまで始められません。') : null;
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', 'aria-label': '費用の上限（ドル）', value: String(caps[name] ?? o.maxCostUsd) });
  cap.addEventListener('input', () => { caps[name] = cap.value; });
  const open = (r) => { location.hash = `#/r/${enc(name)}/${enc(r.id)}`; };
  const inspect = o.playbook === 'inspect';
  const prop = t.proposal;
  const usable = !!(prop && prop.team && !prop.problems.length);
  const useTeam = h('input', { type: 'checkbox', checked: usable, disabled: !usable });
  const k = `${name}|main`;
  const nameField = runNameField(name, nextDrafts[k] || (nextDrafts[k] = {}), inspect ? 'inspect' : usable ? prop.team.playbook : 'build');
  useTeam.addEventListener('change', () => nameField.playbook(useTeam.checked ? prop.team.playbook : 'build'));
  const go = twoPress(inspect ? '点検を始める' : '始める', () => payAsk(p.pay.run, cap.value, '実行する'), async () => { const run = await api('POST', '/api/start', { project: name, maxCostUsd: Number(cap.value), useTeam: useTeam.checked, ...nameField.value() }); delete nextDrafts[k]; open(run); }, 'primary', running || t.running);
  const main = inspect
    ? h('div', { class: 'card' }, h('h2', {}, 'もう一度点検する'),
      h('p', { class: 'small muted' }, `作業フォルダは変えず、役は写しの上で読み、ビルドし、テストします。点検役が指摘を書き、確認役が1つずつ再現し、最後に直す指摘を選ぶカードが出ます。${payNote(p.pay.run)}`),
      h('h3', {}, '点検する範囲'), h('pre', {}, p.request || '(なし)'), nameField.el, h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go),
      h('details', { 'data-key': `opts|${name}` }, h('summary', { class: 'small' }, 'いまの設定'), optionsTable(o)))
    : h('div', { class: 'card' }, h('h2', {}, '仕様どおりに作る'),
      h('p', { class: 'small muted' }, `仕様と合格基準に向けて作ります。作業フォルダに前の成果があれば、その続きからです。${payNote(p.pay.run)}`),
      dispatcherBox(name, p, t, running, cap),
      usable ? h('label', { class: 'check' }, useTeam, '振り分け役の提案で始める（外すと、いまの設定で始めます）') : null,
      nameField.el, h('div', { class: 'row' }, h('span', {}, '上限 $'), cap, go),
      h('details', { 'data-key': `opts|${name}` }, h('summary', { class: 'small' }, 'いまの設定（提案を使わないとき）'), optionsTable(o)));
  const hasSpec = inspect || (await api('GET', `/api/playbooks?project=${enc(name)}`)).playbooks.some((b) => b.id === 'build');
  return [wait, running ? null : await nodeCard(name), gitBox,
    next.steps.length ? h('div', { class: 'card' }, h('h2', {}, `前回（${last.id}）の続き`), next.steps.map((n, i) => proposalCard(name, n, `${last.id}|${i}`, p.pay))) : null,
    ...(last ? [own, hasSpec ? main : null] : [hasSpec ? main : null, own])]; // a new project is there to be built first
}

/** The dispatcher proposes the playbook and the team for the next build; the person reads it, then starts. */
function dispatcherBox(name, p, t, running, cap) {
  const prop = t.proposal;
  if (buildRequests[name] === undefined) buildRequests[name] = (t.request || '').trim();
  const request = h('textarea', { class: 'short', placeholder: '任意。今回やってほしいこと。空なら仕様どおりに作ります。', 'aria-label': '今回の依頼' });
  request.value = buildRequests[name];
  request.addEventListener('input', () => { buildRequests[name] = request.value; });
  const ask = twoPress('進め方を提案させる', () => payAsk(p.pay.dispatch, '0.60', '提案させる'), async () => { await api('POST', '/api/dispatch', { project: name, request: request.value, maxCostUsd: Number(cap.value) }); render(); }, '', running || t.running);
  let result = null;
  if (t.running) result = h('div', {}, h('p', { class: 'small s-running' }, '振り分け役が提案を作っています（1〜2分）… ', helperStop(name, 'dispatch')), t.log ? h('pre', {}, t.log) : null);
  else if (prop) {
    const tm = prop.team;
    const pb = tm ? t.playbooks.find((x) => x.id === tm.playbook) || { name: tm.playbook, builder: 'split' } : null;
    const how = !tm ? [] : pb.builder === 'single'
      ? [['作り方', '1人で作る'], ['作る役', modelChip(pb.builderModel === 'coder' ? tm.models.coder : tm.models.build)]]
      : [['作り方', '設計 → コーディング → 独立レビュー → 修正'], ['設計', modelChip(tm.models.build)], ['コーディング', modelChip(tm.models.coder)]];
    result = h('div', {}, h('h3', {}, `提案（${new Date(prop.proposedAt).toLocaleString('ja-JP')}）`),
      tm ? kvTable([['進め方の型', pb.name], ...how, ['監査', modelChip(tm.models.audit)],
        ['評議会', tm.council ? '行き詰まったら開く' : '開かない'], ['仕様レビュー', tm.specReview ? 'あり' : 'なし'], ['監査後のコードレビュー', tm.codeReview ? 'あり' : 'なし'], ['巡数の上限', String(tm.maxRounds)],
        ['費用の目安', prop.estimate ? `ふつう ${usd(prop.estimate.typical)}、多いとき ${usd(prop.estimate.worst)}（これまでの実行からの概算）` : '-'], ['理由', tm.reasons], ['補足', tm.notes || 'なし']]) : null,
      prop.warnings.length ? h('p', { class: 'small warn' }, '注意: ' + prop.warnings.join(' / ')) : null,
      prop.problems.length ? h('p', { class: 'err' }, 'この提案は使えません: ' + prop.problems.join(' / ')) : null);
  }
  return h('details', { 'data-key': `team|${name}`, ...(t.running || prop ? { open: true } : {}) }, h('summary', {}, '進め方とモデルを振り分け役に相談する（任意）'),
    h('p', { class: 'small muted' }, '仕様、今回の依頼、作業フォルダ、これまでの実行を読んで、進め方の型と役ごとのモデルを提案します。'), h('label', {}, '今回の依頼'), request, ask, result);
}

const kvTable = (rows) => h('table', {}, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))));
function optionsTable(o) {
  const m = (id) => modelChip(id) || '既定';
  const common = [['道具の組', (o.toolkits || []).join(', ') || 'なし（いちばん強い閉じ込め）'], ['読み取り専用フォルダ', o.allowRead.join(', ') || 'なし'], ['確かめるコマンド', o.requireCmds.join(', ') || 'なし']];
  if (o.playbook === 'inspect') return kvTable([['点検役', m(o.buildModel)], ['確認役', m(o.auditModel)], ...common]);
  return kvTable([['作り方', o.singleBuilder ? '1人で作る' : '設計 → コーディング → 独立レビュー → 修正'], ['設計（作る役）', m(o.buildModel)], ...(o.singleBuilder ? [] : [['コーディング', m(o.coderModel)]]), ['監査', m(o.auditModel)],
    ['評議会', o.council === false ? '開かない' : '行き詰まったら開く'], ['仕様レビュー', o.specReview ? 'あり' : 'なし'], ['監査後のコードレビュー', o.codeReview ? 'あり' : 'なし'], ['巡数の上限', String(o.maxRounds)], ...common]);
}
