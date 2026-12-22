// AttractorStudio GUI, part 3: settings for the whole studio. The AI CLIs and their billing, which model does what,
// the vendors' working notes, and the skill library. Uses the helpers of app.js and panels.js. No innerHTML.
'use strict';

const VENDOR_JA = { anthropic: 'Claude（Anthropic）', openai: 'GPT（OpenAI）', google: 'Gemini（Google）' };
const CLI_JA = { claude: 'Claude Code', codex: 'Codex CLI', agy: 'Antigravity CLI' };
const AUTH_JA = { subscription: 'サブスク', apiKey: 'API 利用分' };
const ROLE_ROWS = [['build', '設計'], ['coder', '実装'], ['review', 'コードレビュー'], ['audit', '監査'], ['dispatch', '振り分け'], ['concierge', 'チャットと要約']];
const INSTALL = { claude: 'https://code.claude.com/docs/en/setup', codex: 'https://learn.chatgpt.com/docs/codex/cli', agy: 'https://antigravity.google/docs/getting-started/' };
const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noreferrer noopener' }, text || url);
const dateOf = (t) => new Date(t).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });

/** The unsaved choice of models, kept while the page refreshes itself. */
let aiDraft = null;
const guideDrafts = {};

function modelSelect(catalog, value, onpick) {
  const known = catalog.models.some((m) => m.id === value);
  const s = h('select', {}, known ? null : h('option', { value }, value || '（なし）'),
    Object.keys(VENDOR_JA).map((v) => h('optgroup', { label: VENDOR_JA[v] }, catalog.models.filter((m) => m.vendor === v).map((m) => h('option', { value: m.id }, `${m.label}（$${m.price[0]} / $${m.price[2]}）`)))));
  s.value = value;
  s.addEventListener('change', () => onpick(s.value));
  return s;
}

function checkMark(c) {
  if (!c) return h('span', { class: 'muted' }, '-');
  if (c.running) return h('span', { class: 's-running' }, '確認中…');
  if (c.ok === true) return h('span', { class: 'ok' }, `✓ 動作確認済み（${dateOf(c.at)}）`);
  if (c.ok === false) return h('span', { class: 'err' }, '✕ 通りませんでした');
  return h('span', { class: 'muted' }, '未確認');
}

function assignCard(d) {
  if (!aiDraft) aiDraft = { preset: d.preset, billing: { ...d.billing }, models: { ...d.models }, council: d.council ? { ...d.council, members: [...d.council.members] } : null, dirty: false };
  const a = aiDraft;
  const touch = (f) => { f(); a.preset = null; a.dirty = true; render(); };
  const presets = d.presets.map((p) => {
    const r = h('input', { type: 'radio', name: 'preset', checked: a.preset === p.id });
    r.addEventListener('change', () => {
      const { council, ...models } = p.roles;
      a.preset = p.id; a.models = { ...models }; a.council = { ...council, members: [...council.members] }; a.dirty = true; render();
    });
    return h('label', { class: 'option' }, r, h('span', {}, h('b', {}, p.label), h('div', { class: 'small muted plain' }, p.summary)));
  });
  const used = [...ROLE_ROWS.map(([k]) => a.models[k]), ...(a.council ? [...a.council.members, a.council.dissent, a.council.chair] : [])].filter(Boolean);
  const vendorOf = (id) => (d.catalog.models.find((m) => m.id === id) || {}).vendor || 'anthropic';
  const vendors = Object.keys(VENDOR_JA).filter((v) => used.some((m) => vendorOf(m) === v));
  const use = (id) => (d.catalog.models.find((m) => m.id === id) || {}).use || '';
  const billing = vendors.map((v) => {
    const s = h('select', {}, h('option', { value: 'subscription' }, 'サブスク'), h('option', { value: 'apiKey' }, 'API 利用分'));
    s.value = a.billing[v];
    s.addEventListener('change', () => { a.billing[v] = s.value; a.dirty = true; render(); });
    const cli = d.cliOf[v];
    const st = d.clis.find((c) => c.cli === cli);
    const c = st && st.checks[a.billing[v]];
    return h('tr', {}, h('td', {}, VENDOR_JA[v]), h('td', {}, s), h('td', {}, CLI_JA[cli]), h('td', {}, !st || !st.bin ? h('span', { class: 'err' }, 'この Mac に見つかりません') : checkMark(c)));
  });
  const msg = h('span', { class: 'small' });
  const save = h('button', { class: 'primary', disabled: !a.dirty }, 'この割り当てにする');
  save.addEventListener('click', async () => {
    try { await api('POST', '/api/ai-roles', { ...(a.preset ? { preset: a.preset } : {}), billing: a.billing, models: a.models, ...(a.council ? { council: a.council } : {}) }); aiDraft = null; render(); }
    catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  });
  const undo = a.dirty ? h('button', { class: 'quiet', onclick: () => { aiDraft = null; render(); } }, '変更をやめる') : null;
  return h('div', { class: 'card' }, h('h2', {}, 'どの役にどのモデルを使うか'),
    h('p', { class: 'small muted' }, `いま: ${d.preset ? (d.presets.find((p) => p.id === d.preset) || {}).label || '自分で選んだ組み合わせ' : '自分で選んだ組み合わせ'}。変えると、次に始める実行から使います。プロジェクトの設定で別のモデルを指定していれば、そちらが優先されます。`),
    h('div', { class: 'three' }, presets),
    h('table', {}, h('tr', {}, h('th', {}, '役'), h('th', {}, 'モデル（100万トークンあたりの入力 / 出力）'), h('th', {}, '向いていること')),
      ROLE_ROWS.map(([k, ja]) => h('tr', {}, h('td', {}, ja), h('td', {}, modelSelect(d.catalog, a.models[k] || '', (m) => touch(() => { a.models[k] = m; }))), h('td', { class: 'small muted' }, use(a.models[k])))),
      a.council ? [...a.council.members.map((m, i) => h('tr', {}, h('td', {}, `評議会 ${i + 1}`), h('td', {}, modelSelect(d.catalog, m, (x) => touch(() => { a.council.members[i] = x; }))), h('td', { class: 'small muted' }, use(m)))),
        h('tr', {}, h('td', {}, '評議会の反証役'), h('td', {}, modelSelect(d.catalog, a.council.dissent || a.council.chair, (x) => touch(() => { a.council.dissent = x; }))), h('td', { class: 'small muted' }, 'まとまりかけた案の弱点を突く')),
        h('tr', {}, h('td', {}, '評議会の議長'), h('td', {}, modelSelect(d.catalog, a.council.chair, (x) => touch(() => { a.council.chair = x; }))), h('td', { class: 'small muted' }, use(a.council.chair)))] : null),
    h('h3', {}, '支払い方'), h('table', {}, h('tr', {}, h('th', {}, '会社'), h('th', {}, '支払い方'), h('th', {}, '動かす道具'), h('th', {}, '動作確認')), billing),
    h('p', { class: 'small muted' }, 'サブスクでは、費用の欄は「API なら、いくらか」の目安です。Gemini をサブスクで使うと、途中の費用が分からないため、上限額では止まりません（時間と巡数の上限では止まります）。API 利用分なら上限額で止まります。'),
    h('div', { class: 'row' }, save, undo, msg),
    h('details', { 'data-key': 'ai-sources' }, h('summary', { class: 'small' }, `モデルの選び方の根拠（${d.catalog.checkedAt} 時点）`),
      h('table', {}, h('tr', {}, h('th', {}, 'モデル'), h('th', { class: 'num' }, '入力 / 出力 $'), h('th', { class: 'num' }, 'Terminal-Bench 4.1'), h('th', {}, '向いていること')),
        d.catalog.models.map((m) => h('tr', {}, h('td', {}, m.label), h('td', { class: 'num' }, `${m.price[0]} / ${m.price[2]}`), h('td', { class: 'num' }, m.bench ?? '-'), h('td', { class: 'small' }, m.use)))),
      h('ul', { class: 'small' }, d.catalog.sources.map((s) => h('li', {}, link(s))))));
}

function cliCard(s) {
  const start = (auth) => twoPress(`${AUTH_JA[auth]}で動作確認`, auth === 'apiKey' ? 'API 利用分で数セント使って確かめる' : 'サブスクの枠を少し使って確かめる', async () => { await api('POST', '/api/ai-check', { cli: s.cli, auth }); render(); });
  const rows = [];
  if (!s.bin) rows.push(h('p', {}, 'この Mac に見つかりません。使うときは入れてください: ', link(INSTALL[s.cli], '入れ方（公式）')));
  if (s.outdated) rows.push(h('p', { class: 'warn' }, `${s.outdated.models.join(' と ')} には版 ${s.outdated.need} 以上が必要です。この Mac は ${s.version} なので、`, s.cli === 'claude' ? 'Claude Code を新しくして（ターミナルで claude update。別の道具で入れたなら、その道具で更新）' : '道具を新しくして', 'から始めてください。'));
  if (s.bin && 'subscription' in s.checks) {
    const msg = h('span', { class: 'small' });
    const go = h('button', { disabled: s.signingIn, onclick: async () => { try { await api('POST', '/api/ai-login', { cli: s.cli }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, s.signedIn ? 'サインインし直す' : 'サインインする');
    rows.push(h('div', { class: 'setup-row' }, h('b', {}, 'サブスク'),
      h('div', {}, h('div', {}, s.signedIn === true ? h('span', { class: 'ok' }, '✓ サインイン済み') : s.signedIn === false ? 'サインインしていません' : 'サインインの状態は分かりません', ' ・ ', checkMark(s.checks.subscription)),
        s.cli === 'codex' ? h('p', { class: 'small muted' }, 'ふだんの Codex の設定や会話と混ざらないよう、studio 専用に1度だけサインインします。') : null,
        h('div', { class: 'row' }, go, s.signedIn === false ? null : start('subscription'), msg),
        s.signingIn ? h('p', { class: 'small' }, 'ブラウザの画面でサインインしてください。終わると、ここの表示が変わります。') : null,
        s.signingIn && s.loginLog ? h('pre', {}, s.loginLog) : null,
        s.login ? h('details', { 'data-key': `login|${s.cli}` }, h('summary', { class: 'small' }, 'ブラウザが開かないとき'), h('p', { class: 'small' }, 'ターミナルでこの1行を実行しても同じです。'), h('pre', {}, s.login)) : null,
        problems(s.checks.subscription, `${s.cli}|sub`))));
  }
  if (s.bin && 'apiKey' in s.checks) {
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.hasKey ? '入れ直すときだけ貼り付け' : 'API キーを貼り付け' });
    const msg = h('span', { class: 'small' });
    const save = h('button', { onclick: async () => { const v = key.value; key.value = ''; try { await api('POST', '/api/ai-key', { cli: s.cli, key: v }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, 'キーチェーンに保存');
    rows.push(h('div', { class: 'setup-row' }, h('b', {}, 'API 利用分'),
      h('div', {}, h('div', {}, s.hasKey === true ? h('span', { class: 'ok' }, '✓ キーは保存済み') : s.hasKey === false ? 'キーがありません' : 'キーの有無は分かりません', ' ・ ', checkMark(s.checks.apiKey)),
        h('div', { class: 'row' }, key, save), h('p', { class: 'small muted' }, 'キーは macOS のキーチェーンにだけ入り、画面にも記録にも残りません。'),
        h('div', { class: 'row' }, s.hasKey === false ? null : start('apiKey'), msg), problems(s.checks.apiKey, `${s.cli}|key`))));
  }
  return h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, `${CLI_JA[s.cli]}`, h('span', { class: 'small muted plain' }, ` ${VENDOR_JA[s.vendor]}`)), h('span', { class: 'small muted' }, s.version ? `版 ${s.version}` : '')), rows);
}
function problems(c, key) {
  if (!c || !c.log) return null;
  return h('div', {}, c.failed.length ? h('ul', { class: 'warn small' }, c.failed.map((f) => h('li', {}, f.ja))) : null,
    h('details', { 'data-key': `chk|${key}` }, h('summary', { class: 'small' }, '確認の出力'), h('pre', {}, c.log)));
}

function guideCard(g, budget) {
  const k = g.vendor;
  let draft = null;
  if (g.draft) {
    if (!guideDrafts[k] || guideDrafts[k].from !== g.draft.text) guideDrafts[k] = { from: g.draft.text, text: g.draft.text };
    const t = h('textarea', { rows: '16' }); t.value = guideDrafts[k].text;
    t.addEventListener('input', () => { guideDrafts[k].text = t.value; });
    const msg = h('span', { class: 'small' });
    const decide = (accept) => async () => { try { await api('POST', '/api/guidance-decide', { vendor: k, accept, text: t.value }); delete guideDrafts[k]; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
    draft = h('div', { class: 'proposal' }, h('b', {}, '新しい下書きがあります'), g.draft.summary ? markdown(g.draft.summary) : null,
      g.draft.problems.length ? h('ul', { class: 'warn small' }, g.draft.problems.map((p) => h('li', {}, p))) : null,
      h('label', { class: 'small' }, '全文（直してから使えます。「For the role」が役への指示に入ります）'), t,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: decide(true) }, 'この内容を使う'), h('button', { onclick: decide(false) }, '使わない'), msg));
  }
  return h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, VENDOR_JA[k]), h('span', { class: 'small muted' }, `${g.checked} に確認`)),
    markdown(g.person),
    h('details', { 'data-key': `guide|${k}` }, h('summary', { class: 'small' }, '役への指示に入る文と出典'), markdown(g.role), h('ul', { class: 'small' }, g.sources.map((s) => h('li', {}, link(s))))),
    g.running ? h('p', { class: 'small s-running' }, '公式ページを読んでいます…') : twoPress('公式ページを読み直す', `最大 $${budget} で読み直す（下書きができるだけです）`, async () => { await api('POST', '/api/guidance-refresh', { vendor: k }); render(); }),
    !g.running && !g.draft && g.log && !/draft written/.test(g.log) ? h('details', { 'data-key': `glog|${k}` }, h('summary', { class: 'small warn' }, '前回は下書きができませんでした'), h('pre', {}, g.log)) : null,
    draft);
}

const SEAT_NAME = { ...Object.fromEntries(ROLE_ROWS), dissent: '評議会の反証役', chair: '評議会の議長' };
const seatName = (k) => SEAT_NAME[k] || k.replace('council', '評議会 ');

/** What the vendors have that the list does not, and the drafted next list with its differences. */
function newsCard(n, preset) {
  const label = (id) => { const m = n.draft && n.draft.catalog.models.find((x) => x.id === id); return m ? m.label : id; };
  const msg = h('span', { class: 'small' });
  const act = (path, body) => async () => { try { await api('POST', path, body); aiDraft = null; render(); versionBanner(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const rows = [];
  if (n.retiring.length) rows.push(h('p', { class: 'warn' }, `もうすぐ使えなくなる、または乗り換えを勧められているモデル: ${n.retiring.map((r) => r.id + (r.at ? `（${r.at.slice(0, 10)} まで）` : '')).join('、')}`));
  if (n.draft) {
    const c = n.draft.changes;
    rows.push(h('div', { class: 'proposal' }, h('b', {}, '新しい一覧の下書きがあります'), n.draft.summary ? markdown(n.draft.summary) : null,
      n.draft.problems.length ? h('div', {}, h('p', { class: 'warn small' }, 'このままでは使えません。'), h('ul', { class: 'warn small' }, n.draft.problems.map((p) => h('li', {}, p)))) : null,
      c && c.added.length ? h('table', {}, h('tr', {}, h('th', {}, '増えるモデル'), h('th', { class: 'num' }, '入力 / 出力 $'), h('th', {}, '向いていること'), h('th', {}, '価格の出典')),
        c.added.map((m) => h('tr', {}, h('td', {}, m.label), h('td', { class: 'num' }, `${m.price[0]} / ${m.price[2]}`), h('td', { class: 'small' }, m.use), h('td', { class: 'small' }, link(m.priceSource, '公式ページ'))))) : null,
      c && c.changed.length ? h('ul', { class: 'small' }, c.changed.map((x) => h('li', {}, `${x.label}: ${x.what}`))) : null,
      c && c.presets.length ? h('table', {}, h('tr', {}, h('th', {}, '組み合わせ'), h('th', {}, '役'), h('th', {}, 'いま'), h('th', {}, '変更後')),
        c.presets.map((x) => h('tr', {}, h('td', {}, x.preset), h('td', {}, seatName(x.role)), h('td', {}, label(x.from)), h('td', {}, label(x.to))))) : null,
      c && !c.added.length && !c.changed.length && !c.presets.length ? h('p', { class: 'small' }, 'いまの一覧から変わるところはありません。') : null,
      h('div', { class: 'row' },
        c && preset && c.presets.length ? h('button', { class: 'primary', onclick: act('/api/models-decide', { accept: true, follow: true }) }, '承認して、いまの割り当ても変える') : null,
        c ? h('button', { class: preset && c.presets.length ? '' : 'primary', onclick: act('/api/models-decide', { accept: true }) }, preset && c.presets.length ? '一覧だけ承認する' : 'この一覧にする') : null,
        h('button', { onclick: act('/api/models-decide', { accept: false }) }, '使わない'))));
  } else if (n.fresh.length) {
    rows.push(h('p', {}, h('b', {}, '一覧にないモデルが見つかりました: '), n.fresh.map((f) => f.id).join('、')));
    if (!n.refreshing) rows.push(h('div', { class: 'row' }, h('button', { class: 'quiet', onclick: act('/api/models-ignore', { ids: n.fresh.map((f) => f.id) }) }, 'このモデルは知らせなくてよい')));
  } else if (n.at) rows.push(h('p', {}, '一覧にない新しいモデルは見つかっていません。'));
  if (n.refreshing) rows.push(h('p', { class: 'small s-running' }, '公式ページで価格と性能を調べています…'));
  else if (!n.draft) rows.push(twoPress('価格と性能を調べて下書きを作る', `最大 $${n.budgetUsd} で調べる（下書きができるだけです）`, async () => { await api('POST', '/api/models-refresh', {}); render(); }, n.fresh.length ? 'primary' : ''));
  if (!n.refreshing && !n.draft && n.refreshLog && !/draft written/.test(n.refreshLog)) rows.push(h('details', { 'data-key': 'models-log' }, h('summary', { class: 'small warn' }, '前回は下書きができませんでした'), h('pre', {}, n.refreshLog)));
  return h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, '新しいモデル'), h('span', { class: 'small muted' }, n.checking ? '確かめています…' : n.at ? `${dateOf(n.at)} に確認` : 'まだ確認していません')),
    rows, h('div', { class: 'row' }, h('button', { disabled: n.checking, onclick: act('/api/models-check', {}) }, '今すぐ確かめる'), msg),
    h('p', { class: 'small muted' }, '各社の一覧を1日1回、この画面を開いているときに確かめます。費用はかかりません。モデルが増えても、承認するまで割り当ては変わりません。'),
    n.vendors.length ? h('details', { 'data-key': 'models-vendors' }, h('summary', { class: 'small' }, '各社の一覧の取り方'), h('ul', { class: 'small' }, n.vendors.map((v) => h('li', { class: v.ok ? '' : 'warn' }, `${VENDOR_JA[v.vendor]}: ${v.ok ? `${v.ids.length}件。` : '取れませんでした。'}${v.note}`)))) : null);
}

async function aiView(show) {
  const [d, g, n] = await Promise.all([api('GET', '/api/ai'), api('GET', '/api/guidance'), api('GET', '/api/models-news')]);
  show(h('h1', {}, 'AI とモデル'), newsCard(n, d.preset), assignCard(d),
    h('h2', {}, 'つなぐ AI'), h('p', { class: 'small muted' }, '動作確認では、役が作業フォルダの外を読み書きできないことを本物の CLI で確かめます。同じ確認は、毎回の実行の前にも自動で行います。'),
    d.clis.map(cliCard),
    h('h2', {}, '各社の運用のてびき'), h('p', { class: 'small muted' }, '各社の公式ページから、エージェントをうまく働かせる要点だけを抜き出したものです。そのモデルで動く役の指示に自動で入ります。'),
    g.vendors.map((x) => guideCard(x, g.budgetUsd)));
  return n.checking || n.refreshing || d.clis.some((c) => c.signingIn || Object.values(c.checks).some((x) => x.running)) || g.vendors.some((x) => x.running) ? 4000 : 0;
}

// ---- skills ----

/** What the person is reading: `name` -> { file, text }. */
const reading = {};
const skillForm = { url: '', path: '', text: '' };
let localFound = null;

function skillCard(s) {
  const msg = h('span', { class: 'small' });
  const open = async (file) => { try { const seen = reading[s.name] && reading[s.name].hash === s.meta.hash ? reading[s.name].seen : []; reading[s.name] = { file, hash: s.meta.hash, seen: [...new Set([...seen, file])], text: (await api('GET', `/api/skill-file?name=${enc(s.name)}&file=${enc(file)}`)).text }; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const r = reading[s.name] && reading[s.name].hash === s.meta.hash ? reading[s.name] : null;
  const state = s.approved ? h('span', { class: 'ok' }, '✓ 使える') : s.changed ? h('span', { class: 'warn' }, '中身が変わりました。もう一度確かめてください') : h('span', { class: 's-waiting' }, '承認待ち');
  // Approval comes after reading: the button appears with the text.
  const approve = !s.approved && r ? h('button', { class: 'primary', onclick: async () => { try { await api('POST', '/api/skill-approve', { name: s.name, hash: s.meta.hash }); delete reading[s.name]; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, 'この内容で承認する') : null;
  const unread = r && !s.approved ? s.files.map((f) => f.path).filter((f) => !r.seen.includes(f)) : [];
  const remote = /^https:/.test(s.meta.source);
  return h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, s.name), state), h('p', { class: 'small' }, s.description),
    h('p', { class: 'small muted' }, '取り込み元: ', remote ? link(s.meta.source) : s.meta.source, ` ・ ${dateOf(s.meta.importedAt)} ・ ファイル ${s.files.length}件${s.usedBy.length ? ` ・ 使っているプロジェクト: ${s.usedBy.join('、')}` : ''}`),
    !s.approved && s.warnings.length ? h('ul', { class: 'warn small' }, s.warnings.map((w) => h('li', {}, w))) : null,
    h('div', { class: 'row' }, h('button', { class: s.approved || r ? '' : 'primary', onclick: () => (r ? (delete reading[s.name], render()) : open('SKILL.md')) }, r ? '閉じる' : '中身を読む'),
      remote ? h('button', { onclick: () => { skillForm.url = s.meta.source; fetchFrom(s.meta.source, msg); } }, '更新を確かめる') : null,
      twoPress('外す', s.usedBy.length ? '使っているプロジェクトがありますが、外す' : 'スキル置き場から消す', async () => { await api('POST', '/api/skill-remove', { name: s.name }); render(); }, 'danger'), msg),
    r ? h('div', {}, s.files.length > 1 ? h('div', { class: 'chips file-chips' }, s.files.map((f) => h('button', { class: 'quiet', disabled: f.path === r.file, onclick: () => open(f.path) }, f.path))) : null, h('pre', {}, r.text), unread.length ? h('p', { class: 'small warn' }, `まだ開いていないファイル: ${unread.join('、')}`) : null, approve) : null);
}

async function fetchFrom(url, msg) {
  msg.className = 'small'; msg.textContent = '取得しています…';
  try { await api('POST', '/api/skills-fetch', { url }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
}

function foundTable(found, source) {
  const STATE = { new: '', same: '取り込み済み', differs: '取り込んだものと違います' };
  return h('table', {}, h('tr', {}, h('th', {}, '名前'), h('th', {}, '説明'), h('th')), found.map((f) => {
    const msg = h('div', { class: 'small' });
    const b = f.state === 'unusable' ? h('span', { class: 'small muted' }, `使えません: ${f.problem}`) : f.state === 'same' ? h('span', { class: 'small ok' }, STATE.same)
      : h('button', { onclick: async () => { try { await api('POST', '/api/skills-import', { from: f.from, source }); if (localFound) localFound = (await api('GET', '/api/skills-local')).found; if (source) await api('POST', '/api/skills-fetch', { url: source }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, f.state === 'differs' ? '新しい方に入れ替える' : '取り込む');
    return h('tr', {}, h('td', {}, h('b', {}, f.name), h('div', { class: 'small muted' }, f.place && !source ? f.place : '')), h('td', { class: 'small' }, h('div', { class: 'clamp', title: f.description }, f.description), f.state === 'differs' ? h('div', { class: 'warn' }, STATE.differs) : null), h('td', {}, b, msg));
  }));
}

async function skillsView(show) {
  const d = await api('GET', '/api/skills');
  const bind = (el, k) => { el.value = skillForm[k]; el.addEventListener('input', () => { skillForm[k] = el.value; }); return el; };
  const url = bind(h('input', { type: 'text', placeholder: 'https://github.com/…/…（中のフォルダのアドレスでもかまいません）' }), 'url');
  const dir = bind(h('input', { type: 'text', placeholder: '/Users/…/my-skill（SKILL.md のあるフォルダ）' }), 'path');
  const text = bind(h('textarea', { rows: '8', placeholder: '---\nname: my-skill\ndescription: どんなときに使うか\n---\n\n手順をここに書きます。' }), 'text');
  const m1 = h('span', { class: 'small' }); const m2 = h('span', { class: 'small' }); const m3 = h('span', { class: 'small' }); const m4 = h('span', { class: 'small' });
  const act = (msg, f) => async () => { msg.className = 'small'; msg.textContent = ''; try { await f(); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  show(h('h1', {}, 'スキル'),
    h('p', { class: 'muted small' }, 'スキルは、役に渡す手順書です（SKILL.md のある公開の形式。Claude Code や Codex のスキルと同じ形です）。取り込んで、中身を読んで承認すると、プロジェクトの設定で役ごとに選べます。中身が少しでも変わると、承認し直すまで使われません。'),
    d.skills.length ? d.skills.map(skillCard) : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'まだありません。下から取り込めます。')),
    h('h2', {}, 'スキルを取り込む'),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'この Mac で使っているスキルから'), h('p', { class: 'small muted' }, 'Claude Code と Codex のスキルのフォルダを読むだけで、元のファイルは変えません。'),
      localFound ? (localFound.length ? foundTable(localFound, '') : h('p', { class: 'small' }, '見つかりませんでした。')) : h('button', { onclick: act(m1, async () => { localFound = (await api('GET', '/api/skills-local')).found; }) }, '一覧を見る'), m1),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'GitHub から'), h('p', { class: 'small muted' }, '公開リポジトリの最新版を取得して、中にあるスキルを並べます。中のプログラムは動かしません。'),
      h('div', { class: 'row field-row' }, url, h('button', { onclick: () => fetchFrom(url.value, m2) }, '探す')), m2,
      d.fetched ? h('div', {}, h('p', { class: 'small muted' }, `${d.fetched.url}（${dateOf(d.fetched.at)} に取得）`), foundTable(d.fetched.found, d.fetched.url)) : null),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'フォルダから'), h('div', { class: 'row field-row' }, dir, h('button', { onclick: act(m3, async () => { await api('POST', '/api/skills-import-path', { path: dir.value }); skillForm.path = ''; }) }, '取り込む')), m3),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, '自分で書く'), text, h('div', { class: 'row' }, h('button', { onclick: act(m4, async () => { await api('POST', '/api/skills-write', { text: text.value }); skillForm.text = ''; }) }, '追加する'), m4)));
  return 0;
}
