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

/** `off(m)` = why this model cannot be used now, or ''. It stays selectable: the billing may be changed afterwards. */
function modelSelect(catalog, value, onpick, off = () => '') {
  const known = catalog.models.some((m) => m.id === value);
  const s = h('select', {}, known ? null : h('option', { value }, value || '監査と同じモデル'),
    Object.keys(VENDOR_JA).map((v) => h('optgroup', { label: VENDOR_JA[v] }, catalog.models.filter((m) => m.vendor === v).map((m) => h('option', { value: m.id }, `${m.label}（$${m.price[0]} / $${m.price[2]}）${off(m)}`)))));
  s.value = value;
  s.addEventListener('change', () => onpick(s.value));
  return s;
}

/** How long the role thinks. Only the levels its model has; the first entry leaves it to the model's own default. */
function effortSelect(levels, standard, value, label, onpick) {
  const s = h('select', { 'aria-label': `${label}の考える深さ` }, h('option', { value: '' }, standard ? `標準（${EFFORT_JA[standard]}）` : '標準'), levels.map((e) => h('option', { value: e }, `${EFFORT_JA[e]}（${e}）`)));
  s.value = value || '';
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
  const copy = (c) => ({ billing: { ...c.billing }, models: { ...c.models }, efforts: { ...c.efforts }, council: c.council ? { ...c.council, members: [...c.council.members] } : null });
  const saved = (id) => d.presets.find((p) => p.id === id);
  // `preset`: the saved combination the table was loaded from. `edited`: the table no longer equals it. `dirty`: it differs from what is in use.
  if (!aiDraft) aiDraft = { ...copy(d), preset: saved(d.preset) ? d.preset : null, edited: false, dirty: false, name: '' };
  const a = aiDraft;
  const from = saved(a.preset);
  const touch = (f) => { f(); a.edited = true; a.dirty = true; render(); };
  const off = (m) => (a.billing[m.vendor] === 'subscription' && d.offered[m.vendor] && !d.offered[m.vendor].includes(m.id) ? ' ※このサブスクでは使えません' : '');
  const pick = (value, onpick) => modelSelect(d.catalog, value, onpick, off);
  const info = (id) => d.catalog.models.find((m) => m.id === id);
  const effort = (k, ja) => { const m = info(a.models[k]); return m ? effortSelect(m.efforts, m.defaultEffort, a.efforts[k], ja, (e) => touch(() => { a.efforts[k] = e; })) : null; };
  const used = [...ROLE_ROWS.map(([k]) => a.models[k]), ...(a.council ? [...a.council.members, a.council.dissent, a.council.chair] : [])].filter(Boolean);
  const vendorOf = (id) => (d.catalog.models.find((m) => m.id === id) || {}).vendor || 'anthropic';
  const vendors = Object.keys(VENDOR_JA).filter((v) => used.some((m) => vendorOf(m) === v));
  const use = (id) => (d.catalog.models.find((m) => m.id === id) || {}).use || '';
  const billing = vendors.map((v) => {
    const s = h('select', {}, h('option', { value: 'subscription' }, 'サブスク'), h('option', { value: 'apiKey' }, 'API 利用分'));
    s.value = a.billing[v];
    s.addEventListener('change', () => touch(() => { a.billing[v] = s.value; }));
    const cli = d.cliOf[v];
    const st = d.clis.find((c) => c.cli === cli);
    const c = st && st.checks[a.billing[v]];
    return h('tr', {}, h('td', {}, VENDOR_JA[v]), h('td', {}, s), h('td', {}, CLI_JA[cli]), h('td', {}, !st || !st.bin ? h('span', { class: 'err' }, 'この Mac に見つかりません') : checkMark(c)));
  });
  const msg = h('span', { class: 'small' });
  const missing = [...new Set(used)].map((id) => d.catalog.models.find((m) => m.id === id)).filter((m) => m && off(m)).map((m) => m.label);
  const choice = () => ({ billing: a.billing, models: a.models, efforts: a.efforts, ...(a.council ? { council: a.council } : {}) });
  const act = (f) => async () => { try { await f(); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const save = h('button', { class: 'primary', disabled: !a.dirty, onclick: act(async () => { await api('POST', '/api/ai-roles', { ...(from && !a.edited ? { preset: a.preset } : {}), ...choice() }); aiDraft = null; }) }, 'この割り当てを標準にする');
  const undo = a.dirty ? h('button', { class: 'quiet', onclick: () => { aiDraft = null; render(); } }, '変更をやめる') : null;

  // Saved combinations: load one into the table, save the table under a name, change or remove the loaded one.
  const load = h('select', { 'aria-label': '保存した組み合わせ' }, h('option', { value: '' }, d.presets.length ? '選んでください' : 'まだありません'), d.presets.map((p) => h('option', { value: p.id }, p.label)));
  load.value = a.preset || '';
  load.addEventListener('change', () => { const p = saved(load.value); if (p) { Object.assign(a, copy(p), { preset: p.id, edited: false, dirty: p.id !== d.preset }); render(); } });
  const name = h('input', { type: 'text', maxlength: '40', placeholder: '新しい名前（例: ふだん用、3社で確かめる）', value: a.name });
  name.addEventListener('input', () => { a.name = name.value; });
  const keep = h('button', { onclick: act(async () => { const r = await api('POST', '/api/preset-save', { label: name.value, ...choice() }); Object.assign(a, { preset: r.id, edited: false, dirty: true, name: '' }); }) }, 'この組み合わせを保存');
  const users = from && from.usedBy.length ? `使っているプロジェクト: ${from.usedBy.join('、')}` : '';
  const presetBox = h('div', {}, h('h3', {}, '保存した組み合わせ'),
    h('div', { class: 'row' }, load,
      from && a.edited ? h('button', { onclick: act(async () => { await api('POST', '/api/preset-save', { id: from.id, label: from.label, ...choice() }); Object.assign(a, { edited: false, dirty: from.id !== d.preset }); }) }, `「${from.label}」に上書き保存`) : null,
      from ? twoPress('消す', `「${from.label}」を消す`, async () => { await api('POST', '/api/preset-remove', { id: from.id }); aiDraft = null; render(); }, 'danger') : null),
    from ? h('p', { class: 'small muted' }, a.edited ? `「${from.label}」から変えています。` : `「${from.label}」を下の表に出しています。`, users) : null,
    h('div', { class: 'row field-row' }, name, keep),
    h('p', { class: 'small muted' }, '下の表のモデル、考える深さ、支払い方を、まとめて名前で保存します。プロジェクトの設定で名前を選ぶと、そのプロジェクトだけに使えます。上書き保存すると、使っているプロジェクトと標準にも、次の実行から効きます。'));
  return h('div', { class: 'card' }, h('h2', {}, 'どの役にどのモデルを使うか'),
    h('p', { class: 'small muted' }, `いまの標準: ${saved(d.preset) ? saved(d.preset).label : '名前を付けていない組み合わせ'}。組み合わせを指定していないプロジェクトは、すべてこれを使います。変えると、次に始める実行から効きます。`),
    presetBox, h('h3', {}, '割り当て'),
    h('table', {}, h('tr', {}, h('th', {}, '役'), h('th', {}, 'モデル（100万トークンあたりの入力 / 出力）'), h('th', {}, '考える深さ（エフォート）'), h('th', {}, '向いていること')),
      ROLE_ROWS.map(([k, ja]) => h('tr', {}, h('td', {}, ja), h('td', {}, pick(a.models[k] || '', (m) => touch(() => { a.models[k] = m; if (!info(m).efforts.includes(a.efforts[k])) a.efforts[k] = ''; }))), h('td', {}, effort(k, ja)), h('td', { class: 'small muted' }, use(a.models[k])))),
      a.council ? [...a.council.members.map((m, i) => h('tr', {}, h('td', {}, `評議会 ${i + 1}`), h('td', {}, pick(m, (x) => touch(() => { a.council.members[i] = x; }))), i ? h('td') : h('td', {}, effortSelect(['low', 'medium', 'high', 'xhigh', 'max'], null, a.council.effort, '評議会', (e) => touch(() => { a.council.effort = e; })), h('div', { class: 'small muted' }, '評議会の全員に効きます')), h('td', { class: 'small muted' }, use(m)))),
        h('tr', {}, h('td', {}, '評議会の反証役'), h('td', {}, pick(a.council.dissent || a.council.chair, (x) => touch(() => { a.council.dissent = x; }))), h('td'), h('td', { class: 'small muted' }, 'まとまりかけた案の弱点を突く')),
        h('tr', {}, h('td', {}, '評議会の議長'), h('td', {}, pick(a.council.chair, (x) => touch(() => { a.council.chair = x; }))), h('td'), h('td', { class: 'small muted' }, use(a.council.chair)))] : null),
    h('p', { class: 'small muted' }, '深くするほど、よく考えて確かめますが、時間と費用（サブスクでは枠）が増えます。モデルにない深さは、その下でいちばん深いものになります。'),
    h('h3', {}, '支払い方'), h('table', {}, h('tr', {}, h('th', {}, '会社'), h('th', {}, '支払い方'), h('th', {}, '動かす道具'), h('th', {}, '動作確認')), billing),
    h('p', { class: 'small muted' }, 'サブスクでは、費用の欄は「API なら、いくらか」の目安です。Gemini をサブスクで使うと、途中の費用が分からないため、上限額では止まりません（時間と巡数の上限では止まります）。API 利用分なら上限額で止まります。'),
    missing.length ? h('p', { class: 'warn small' }, `このアカウントの Antigravity の一覧に無いモデルです。サブスクでは動きません: ${missing.join('、')}。別のモデルにするか、支払い方を API 利用分にしてください。`) : null,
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

/** What the vendors have that the list does not, and the drafted next list with its differences. */
function newsCard(n) {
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
      c && !c.added.length && !c.changed.length ? h('p', { class: 'small' }, 'いまの一覧から変わるところはありません。') : null,
      h('div', { class: 'row' },
        c ? h('button', { class: 'primary', onclick: act('/api/models-decide', { accept: true }) }, 'この一覧にする') : null,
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

/** Where runs go when a project says "cloud": one private repository, and the sign-in the person puts there themselves. */
function cloudCard(c) {
  const at = h('input', { type: 'text', 'data-keep': 'cloud|repo', value: c.repo || '', placeholder: '例: https://github.com/you/studio-cloud', 'aria-label': 'クラウドで使うリポジトリの URL' });
  const msg = h('span', { class: 'small', role: 'status' });
  const save = async (repo, m) => {
    msg.textContent = '確かめています…'; msg.className = 'small';
    try { await api('POST', '/api/cloud', { repo }); dropKept('cloud|'); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  return h('div', { class: 'card' },
    h('p', { class: 'small muted' }, '実行を、この Mac の代わりに GitHub の機械（Linux）で動かします。始めたあとは Mac を閉じても進み、studio を開いたときに結果を取り込みます。使うかどうかは、プロジェクトの設定の「動かす場所」で決めます。いま使えるのは Claude のサブスクだけです。'),
    h('ol', { class: 'steps-list' },
      h('li', {}, link('https://github.com/new?name=studio-cloud&visibility=private', '非公開のリポジトリを1つ作る'), '（中身は空のままで構いません。コードと記録が通るので、必ず Private にします）'),
      h('li', {}, 'その URL を入れて、つなぐ', h('div', { class: 'row field-row' }, at, h('button', { class: c.repo ? '' : 'primary', onclick: () => save(at.value) }, c.repo ? 'つなぎ直す' : 'つなぐ')), msg),
      h('li', {}, 'ターミナルで ', h('code', {}, 'claude setup-token'), ' を実行し、出てきた文字列を GitHub に登録する。名前は ', h('code', {}, 'CLAUDE_CODE_OAUTH_TOKEN'), ' です。',
        c.page ? [' ', link(`${c.page}/settings/secrets/actions/new`, '登録する画面を開く')] : ' 登録する画面へのリンクは、つなぐとここに出ます。', h('div', { class: 'small muted' }, 'この文字列は1年使えます。studio には入れないでください（GitHub だけが持ちます）。'))),
    c.repo ? h('p', { class: 'small' }, h('span', { class: 'ok' }, '✓ つながっています'), ' ', link(`${c.page}/actions`, 'GitHub で動きを見る'), ' ', h('button', { class: 'quiet', onclick: () => save('') }, 'クラウドを使うのをやめる')) : null,
    h('p', { class: 'small muted' }, '料金: GitHub の無料枠（Free で月 $12 分）を使います。Linux は1時間でおよそ $0.36 なので、約33時間分です。支払い方法を登録していなければ、枠を超えると止まるだけで、請求はありません。'));
}

async function aiView(show) {
  const [d, g, n, cloud] = await Promise.all([api('GET', '/api/ai'), api('GET', '/api/guidance'), api('GET', '/api/models-news'), api('GET', '/api/cloud')]);
  show(crumbs(['AI とモデル']), h('h1', {}, 'AI とモデル'), newsCard(n), assignCard(d),
    h('h2', {}, 'つなぐ AI'), h('p', { class: 'small muted' }, '動作確認では、役が作業フォルダの外を読み書きできないことを本物の CLI で確かめます。同じ確認は、毎回の実行の前にも自動で行います。'),
    d.clis.map(cliCard),
    h('h2', {}, 'クラウド'), cloudCard(cloud),
    h('h2', {}, '各社の運用のてびき'), h('p', { class: 'small muted' }, '各社の公式ページから、エージェントをうまく働かせる要点だけを抜き出したものです。そのモデルで動く役の指示に自動で入ります。'),
    g.vendors.map((x) => guideCard(x, g.budgetUsd)));
  return n.checking || n.refreshing || d.clis.some((c) => c.signingIn || Object.values(c.checks).some((x) => x.running)) || g.vendors.some((x) => x.running) ? 4000 : 0;
}

// ---- skills ----

/** What the person is reading: `name` -> { file, text }. */
const reading = {};
const skillForm = { url: '', path: '', text: '' };
let localFound = null;

/** What to know before approving: a plain sentence on what to do, then the lines themselves, each one press away. */
function lookNote(s, open) {
  const strong = s.scan && s.scan.strong;
  const m = s.mentions;
  const rest = [m.links ? `リンク ${m.links} 行` : '', m.words ? `「password」などの言葉 ${m.words} 行` : ''].filter(Boolean).join('、');
  const advice = s.serious || strong ? ['err', '目安: 下の赤い所を読んでください。なぜ必要なのか分からなければ、承認しないでください。承認しなければ使われません。']
    : s.places.length ? ['', '目安: 下の所だけ見れば足ります。スキルの目的に合っていれば（例: 公開の手順で通信する）問題ありません。合わない、または分からないときは、承認しないでおけば使われません。']
      : ['', '目安: 気をつける命令は見つかりませんでした。作った人を信用できるなら、承認してかまいません。'];
  return h('div', { class: 'small' }, h('p', { class: advice[0] }, advice[1]),
    s.warnings.length ? h('ul', { class: 'warn' }, s.warnings.map((w) => h('li', {}, w))) : null,
    s.hosts.length ? h('p', {}, `プログラムに書かれている行き先: ${s.hosts.join('、')}`) : null,
    s.places.length ? h('details', { 'data-key': `look|${s.name}`, open: s.serious }, h('summary', {}, `該当する行を見る（${s.places.length} 行）`),
      h('ul', {}, s.places.map((p) => h('li', { class: p.serious ? 'err' : '' }, `${p.why}: `, h('button', { class: 'quiet', onclick: () => open(p.file, p.line) }, `${p.file} の ${p.line} 行目を開く`), h('div', {}, h('code', {}, p.text)))))) : null,
    rest ? h('p', { class: 'muted' }, `ほかに ${rest}がありますが、命令ではないので数だけ出しています。`) : null);
}

/** The file being read, with the lines to look at marked; the one asked for is scrolled to. */
function skillText(s, r) {
  const lines = new Set(s.places.filter((p) => p.file === r.file).map((p) => p.line));
  if (r.line) lines.add(r.line);
  if (!lines.size) return h('pre', {}, r.text);
  let target = null;
  const parts = r.text.split('\n').map((t, i) => { if (!lines.has(i + 1)) return t + '\n'; const el = h('mark', {}, t || ' '); if (i + 1 === r.line) target = el; return [el, '\n']; });
  const pre = h('pre', {}, parts.flat());
  if (target) { r.line = null; setTimeout(() => target.scrollIntoView({ block: 'center' }), 50); }
  return pre;
}

function skillCard(s, scanner) {
  const msg = h('span', { class: 'small' });
  const open = async (file, line) => { try { const seen = reading[s.name] && reading[s.name].hash === s.meta.hash ? reading[s.name].seen : []; reading[s.name] = { file, line, hash: s.meta.hash, seen: [...new Set([...seen, file])], text: (await api('GET', `/api/skill-file?name=${enc(s.name)}&file=${enc(file)}`)).text }; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const r = reading[s.name] && reading[s.name].hash === s.meta.hash ? reading[s.name] : null;
  const state = s.approved ? h('span', { class: 'ok' }, '✓ 使える') : s.changed ? h('span', { class: 'warn' }, '中身が変わりました。もう一度確かめてください') : h('span', { class: 's-waiting' }, '承認待ち');
  // Approval comes after reading: the button appears with the text.
  const approve = !s.approved && r ? h('button', { class: 'primary', onclick: async () => { try { await api('POST', '/api/skill-approve', { name: s.name, hash: s.meta.hash }); delete reading[s.name]; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, 'この内容で承認する') : null;
  const unread = r && !s.approved ? s.files.map((f) => f.path).filter((f) => !r.seen.includes(f)) : [];
  const remote = /^https:/.test(s.meta.source);
  return h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h3', { class: 'flat' }, s.name), state), h('p', { class: 'small' }, s.description),
    h('p', { class: 'small muted' }, '取り込み元: ', remote ? link(s.meta.source) : s.meta.source, ` ・ ${dateOf(s.meta.importedAt)} ・ ファイル ${s.files.length}件${s.usedBy.length ? ` ・ 渡しているプロジェクト: ${s.usedBy.join('、')}` : ''}`),
    s.approved && !s.usedBy.length ? h('p', { class: 'small warn' }, '承認済みですが、まだどのプロジェクトの役にも渡していません。プロジェクトの「設定と取り込み」の「スキル」で、渡す役を選ぶと使われます。') : null,
    s.approved ? null : lookNote(s, open),
    scanNote(s, scanner, open),
    h('div', { class: 'row' }, h('button', { class: s.approved || r ? '' : 'primary', onclick: () => (r ? (delete reading[s.name], render()) : open('SKILL.md')) }, r ? '閉じる' : '中身を読む'),
      remote ? h('button', { onclick: () => { skillForm.url = s.meta.source; fetchFrom(s.meta.source, msg); } }, '更新を確かめる') : null,
      twoPress('外す', s.usedBy.length ? '使っているプロジェクトがありますが、外す' : 'スキル置き場から消す', async () => { await api('POST', '/api/skill-remove', { name: s.name }); render(); }, 'danger'), msg),
    r ? h('div', {}, s.files.length > 1 ? h('div', { class: 'chips file-chips' }, s.files.map((f) => h('button', { class: 'quiet', disabled: f.path === r.file, onclick: () => open(f.path) }, f.path))) : null, skillText(s, r), unread.length ? h('p', { class: 'small warn' }, `まだ開いていないファイル: ${unread.join('、')}`) : null, approve) : null);
}

async function fetchFrom(url, msg) {
  msg.className = 'small'; msg.textContent = '取得しています…';
  try { await api('POST', '/api/skills-fetch', { url }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
}

/** Which rows are ticked, when the person changed it: key -> true/false. */
const picks = new Map();
/** Ticks for a list with one button for all ticked rows. `rows`: { key, on } where `on` is the tick to begin with. */
function pickList(rows, label, confirm, run) {
  const ticked = () => rows.filter((r) => picks.get(r.key) ?? r.on);
  const go = twoPress(label(ticked().length), () => confirm(ticked().length), async () => { await run(ticked()); for (const r of rows) picks.delete(r.key); render(); });
  const b = go.querySelector('button');
  const count = () => { b.textContent = label(ticked().length); b.disabled = !ticked().length; for (const r of rows) r.box.checked = picks.get(r.key) ?? r.on; };
  for (const r of rows) { r.box = h('input', { type: 'checkbox', 'aria-label': r.name }); r.box.addEventListener('change', () => { picks.set(r.key, r.box.checked); count(); }); }
  count();
  const all = (v) => h('button', { class: 'quiet', onclick: () => { for (const r of rows) picks.set(r.key, v); count(); } }, v ? '全部選ぶ' : '全部外す');
  return h('div', { class: 'row' }, go, all(true), all(false));
}
/** What the last action on many said, until the next one. */
let bulkSaid = null;
const saidOf = (results, done) => { const bad = results.filter((r) => r.problem); return { text: `${results.length - bad.length}件を${done}`, bad }; };
const bulkNote = () => (bulkSaid ? h('div', { class: 'card', role: 'status' }, h('p', { class: 'flat' }, bulkSaid.text), bulkSaid.bad.length ? h('ul', { class: 'small warn' }, bulkSaid.bad.map((r) => h('li', {}, `${r.name}: ${r.problem}`))) : null) : null);

function foundTable(found, source) {
  const names = new Set();
  // The same name can stand in several places: only the first is ticked. An update replaces something, so it is not ticked.
  const rows = found.filter((f) => f.state === 'new' || f.state === 'differs').map((f) => { const on = f.state === 'new' && !names.has(f.name); names.add(f.name); return { key: `i|${f.from}`, name: f.name, on, f }; });
  const bar = rows.length ? pickList(rows, (n) => `選んだ ${n} 件を取り込む`, (n) => `${n} 件を取り込む（まだ使われません）`, async (list) => {
    bulkSaid = saidOf((await api('POST', '/api/skills-import', { picks: list.map((r) => ({ from: r.f.from, source })) })).results, '取り込みました。承認すると使えます');
    if (localFound) localFound = (await api('GET', '/api/skills-local')).found;
  }) : null;
  return h('div', {}, bar, h('table', {}, h('tr', {}, h('th'), h('th', {}, '名前'), h('th', {}, '説明'), h('th', {}, '状態')), found.map((f) => {
    const row = rows.find((r) => r.f === f);
    const state = f.state === 'unusable' ? h('span', { class: 'small muted' }, `使えません: ${f.problem}`) : f.state === 'same' ? h('span', { class: 'small ok' }, '取り込み済み')
      : f.state === 'differs' ? h('span', { class: 'small warn' }, '取り込んだものと違います。選ぶと入れ替えます') : h('span', { class: 'small muted' }, 'まだ');
    return h('tr', {}, h('td', {}, row ? row.box : null), h('td', {}, h('b', {}, f.name), h('div', { class: 'small muted' }, f.place)), h('td', { class: 'small' }, h('div', { class: 'clamp', title: f.description }, f.description)), h('td', {}, state));
  })));
}

/** SkillSpector's kinds of findings, for the person. */
const SCAN_JA = { 'Prompt Injection': '指示の乗っ取り', 'Anti-Refusal': '断らせない指示', 'Data Exfiltration': 'データの持ち出し', 'Privilege Escalation': '権限や秘密への手出し', 'Supply Chain': '部品の取り込み元', 'Excessive Agency': '確認なしの行動', 'Output Handling': '出力の扱い',
  'System Prompt Leakage': '指示の聞き出し', 'Memory Poisoning': '記憶の書き換え', 'Tool Misuse': '道具の悪用', 'Rogue Agent': '勝手な動き', 'Trigger Abuse': '呼ばれ方の細工', 'Behavioral AST': '危ない命令', 'Data Flow': '秘密の流れ', 'Taint Tracking': '秘密の流れ', 'MCP Least Privilege': '使う道具の未申告', 'MCP Tool Poisoning': '道具の説明の細工', 'MCP Rug Pull': '後から変わりうる部品' };
const SCAN_SEV = { CRITICAL: '重大', HIGH: '強い', MEDIUM: '中', LOW: '弱い' };
/** What the automatic check says about one skill, with the places to look at folded away. */
function scanNote(s, scanner, open = null) {
  const c = s.scan;
  if (!c) return scanner.ready ? h('div', { class: 'muted small' }, scanner.scanning ? '自動検査中…' : '自動検査はまだです') : null;
  if (c.error) return h('div', { class: 'warn small' }, `自動検査ができませんでした: ${c.error}`);
  const head = c.strong ? `自動検査: 強い疑い ${c.strong} 件${c.findings.length > c.strong ? `、ほか ${c.findings.length - c.strong} 件` : ''}` : c.findings.length ? `自動検査: 強い疑いなし（弱いもの ${c.findings.length} 件）` : '自動検査: 何も見つかりませんでした';
  const place = (file, line) => { const t = `${file}${line ? ` の ${line} 行目` : ''}`; return open && s.files.some((f) => f.path === file) ? h('button', { class: 'quiet', onclick: () => open(file, line) }, t) : t; };
  const partial = c.unread && c.unread.length ? h('details', { 'data-key': `unread|${s.name}` }, h('summary', { class: 'muted' }, `大きすぎるなどで、最後まで検査できなかったファイル: ${c.unread.length} 件`),
    h('p', { class: 'muted' }, '危ないという意味ではありません。心配なら、中身を見てください。'), h('ul', {}, c.unread.map((f) => h('li', {}, place(f, null))))) : c.partial ? h('div', { class: 'muted small' }, '読み切れなかった部分があります') : null;
  if (!c.findings.length) return h('div', { class: 'small' }, h('div', { class: 'muted' }, head), partial);
  return h('div', { class: 'small' }, h('details', { 'data-key': `scan|${s.name}` }, h('summary', { class: c.strong ? 'err' : 'muted' }, head),
    h('p', { class: 'muted' }, '言葉や形だけで探すので、表や説明の中の言葉にも反応します。下の行が命令でなく、例や説明の文なら、心配は小さいです。'),
    h('ul', {}, c.findings.slice(0, 30).map((f) => h('li', {}, `${SCAN_SEV[f.severity] || f.severity}・${SCAN_JA[f.category] || f.category}: `, place(f.file, f.line), f.around || f.text ? h('div', {}, h('code', {}, f.around || f.text)) : null))), c.findings.length > 30 ? h('p', {}, `ほか ${c.findings.length - 30} 件`) : null), partial);
}

/** The tool behind the automatic check: install it once; after that it runs by itself. */
function scannerCard(sc, skills) {
  const failed = skills.filter((s) => s.scan && s.scan.error).length;
  if (sc.ready && !sc.installing) return h('p', { class: 'small muted' }, sc.scanning ? '取り込んだスキルを自動検査しています…' : 'スキルは、取り込むと自動で検査されます（NVIDIA SkillSpector）。何も見つからなくても安全の証明にはならないので、承認はあなたが決めます。',
    failed && !sc.scanning ? [' ', h('button', { class: 'quiet', onclick: async () => { await api('POST', '/api/skills-scan', {}); render(); } }, `できなかった ${failed} 件をやり直す`)] : null);
  return h('div', { class: 'card' }, h('h3', { class: 'flat' }, '危険なスキルの自動検査'),
    h('p', { class: 'small' }, 'NVIDIA が公開している検査の道具 SkillSpector（無料、Apache 2.0）で、取り込んだスキルを自動で調べます。鍵を盗む、データを外へ送る、指示を乗っ取るといった危ない型を、AI を使わずに探します。スキルの中身は外に送りません。'),
    h('p', { class: 'small muted' }, '専用のフォルダに入れます（約260MB、入れるときだけ通信します）。ふだんの Python の環境は変えません。'),
    sc.failed ? h('div', {}, h('p', { class: 'warn small' }, '前回は入りませんでした。'), h('pre', {}, sc.failed)) : null,
    sc.installing ? h('p', { class: 'small', role: 'status' }, '入れています…（数分かかることがあります）') : twoPress('自動検査を入れる', 'SkillSpector を取得して入れる', async () => { await api('POST', '/api/scanner-install', {}); render(); }));
}

/** Everything that waits for approval, approved together. Ones with signs of hidden instructions are left to be read one by one. */
function pendingCard(skills, scanner) {
  const wait = skills.filter((s) => !s.approved);
  if (wait.length < 2) return null;
  const rows = wait.filter((s) => !s.alone).map((s) => ({ key: `a|${s.name}|${s.meta.hash}`, name: s.name, on: true, s }));
  const bar = rows.length ? pickList(rows, (n) => `選んだ ${n} 件を承認する`, (n) => `${n} 件を、いまの中身のまま承認する`, async (list) => {
    bulkSaid = saidOf((await api('POST', '/api/skills-approve', { picks: list.map((r) => ({ name: r.s.name, hash: r.s.meta.hash })) })).results, '承認しました');
  }) : null;
  return h('div', { class: 'card ask' }, h('h2', {}, `承認待ち ${wait.length} 件`),
    h('p', { class: 'small' }, '作った人を信用できるものは、ここでまとめて承認できます。スキルは役への指示になるので、知らない人が作ったものは、下で中身を読んでからにしてください。'), bar,
    h('table', {}, h('tr', {}, h('th'), h('th', {}, '名前と取り込み元'), h('th', {}, '気をつける点')), wait.map((s) => {
      const row = rows.find((r) => r.s === s);
      return h('tr', {}, h('td', {}, row ? row.box : null), h('td', {}, h('b', {}, s.name), h('div', { class: 'small muted' }, s.meta.source), s.changed ? h('div', { class: 'small warn' }, '承認の後に中身が変わりました') : null),
        h('td', { class: 'small' }, s.alone ? h('div', { class: s.serious || s.scan?.strong ? 'err' : 'warn' }, s.alone) : null, scanNote(s, scanner), s.warnings.length ? s.warnings.map((w) => h('div', { class: 'muted' }, w)) : s.scan || s.alone ? null : h('span', { class: 'muted' }, 'なし'), s.places.length ? h('div', { class: 'muted' }, '場所は、下のそれぞれの欄で開けます') : null));
    })));
}

async function skillsView(show) {
  const d = await api('GET', '/api/skills');
  const bind = (el, k) => { el.value = skillForm[k]; el.addEventListener('input', () => { skillForm[k] = el.value; }); return el; };
  const url = bind(h('input', { type: 'text', placeholder: 'https://github.com/…/…（中のフォルダのアドレスでもかまいません）' }), 'url');
  const dir = bind(h('input', { type: 'text', placeholder: '/Users/…/my-skill（SKILL.md のあるフォルダ）' }), 'path');
  const text = bind(h('textarea', { rows: '8', placeholder: '---\nname: my-skill\ndescription: どんなときに使うか\n---\n\n手順をここに書きます。' }), 'text');
  const m1 = h('span', { class: 'small' }); const m2 = h('span', { class: 'small' }); const m3 = h('span', { class: 'small' }); const m4 = h('span', { class: 'small' });
  const act = (msg, f) => async () => { msg.className = 'small'; msg.textContent = ''; try { await f(); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  show(crumbs(['スキル']), h('h1', {}, 'スキル'),
    h('p', { class: 'muted small' }, 'スキルは、役に渡す手順書です（SKILL.md のある公開の形式。Claude Code や Codex のスキルと同じ形です）。取り込んで、中身を読んで承認すると、プロジェクトの設定で役ごとに選べます。中身が少しでも変わると、承認し直すまで使われません。'),
    scannerCard(d.scanner, d.skills), bulkNote(), pendingCard(d.skills, d.scanner),
    d.skills.length ? d.skills.map((s) => skillCard(s, d.scanner)) : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'まだありません。下から取り込めます。')),
    h('h2', {}, 'スキルを取り込む'),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'この Mac で使っているスキルから'), h('p', { class: 'small muted' }, 'Claude Code と Codex のスキルのフォルダを読むだけで、元のファイルは変えません。'),
      localFound ? (localFound.length ? foundTable(localFound, '') : h('p', { class: 'small' }, '見つかりませんでした。')) : h('button', { onclick: act(m1, async () => { localFound = (await api('GET', '/api/skills-local')).found; }) }, '一覧を見る'), m1),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'GitHub から'), h('p', { class: 'small muted' }, '公開リポジトリの最新版を取得して、中にあるスキルを並べます。中のプログラムは動かしません。'),
      h('div', { class: 'row field-row' }, url, h('button', { onclick: () => fetchFrom(url.value, m2) }, '探す')), m2,
      d.fetched ? h('div', {}, h('p', { class: 'small muted' }, `${d.fetched.url}（${dateOf(d.fetched.at)} に取得）`), foundTable(d.fetched.found, d.fetched.url)) : null),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, 'フォルダから'), h('div', { class: 'row field-row' }, dir, chooseButton(dir, { message: 'SKILL.md のあるフォルダを選んでください' }), h('button', { onclick: act(m3, async () => { await api('POST', '/api/skills-import-path', { path: dir.value }); skillForm.path = ''; }) }, '取り込む')), m3),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, '自分で書く'), text, h('div', { class: 'row' }, h('button', { onclick: act(m4, async () => { await api('POST', '/api/skills-write', { text: text.value }); skillForm.text = ''; }) }, '追加する'), m4)));
  return d.scanner.installing || d.scanner.scanning ? 4000 : 0;
}
