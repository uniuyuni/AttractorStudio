// AttractorStudio GUI, part 6: the person's rules (coding conventions and folder structure per language), shared by all
// projects and per project. Uses the helpers of the other files. No innerHTML.
'use strict';

/** The rule being written: { project (absent = shared), name, text, replace, title }. Survives the page's refresh. */
let ruleDraft = null;
let localRuleList = null;
const NEW_RULE = '---\ndescription: 何についての決まりか\nglobs: ["**/*.swift"]\n---\n## フォルダ構成\n- \n\n## 書き方\n- \n';
const ruleTitle = (r) => h('div', {}, h('b', {}, r.name), r.description ? h('div', { class: 'small muted' }, r.description) : null);
const filesOf = (r) => (r.globs.length ? r.globs.join('、') : 'すべてのファイル');
const ruleBody = (r, key) => h('details', { 'data-key': `rule|${key}|${r.name}` }, h('summary', { class: 'small' }, '中身を見る'), markdown(r.body),
  r.sources.length ? h('p', { class: 'small muted' }, '元にした資料: ', r.sources.flatMap((s, i) => [i ? '、' : null, /^https:/.test(s) ? link(s) : s])) : null,
  r.notes.length ? h('ul', { class: 'warn small' }, r.notes.map((n) => h('li', {}, n))) : null);
/** Opens the editor at the top of the page the person is on. */
function editRule(d) { ruleDraft = d; render().then(() => document.getElementById('rule-editor')?.scrollIntoView({ block: 'start' })); }

function ruleEditor(project) {
  const d = ruleDraft;
  if (!d || (d.project || '') !== (project || '')) return null;
  const name = h('input', { type: 'text', value: d.name, disabled: d.replace, placeholder: '例: swift（英小文字・数字・ハイフン）', 'aria-label': 'ルールの名前' });
  name.addEventListener('input', () => { d.name = name.value.trim(); });
  const text = h('textarea', { rows: '22', 'aria-label': 'ルールの中身' }); text.value = d.text;
  text.addEventListener('input', () => { d.text = text.value; });
  const msg = h('span', { class: 'small', role: 'status' });
  const save = h('button', { class: 'primary', onclick: async () => {
    try { await api('POST', '/api/rule-save', { ...(project ? { project } : {}), name: d.name, text: d.text, replace: d.replace }); ruleDraft = null; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  } }, '保存する');
  return h('div', { class: 'card', id: 'rule-editor' }, h('h3', { class: 'flat' }, d.title),
    h('label', {}, '名前'), name, h('label', {}, '中身'), text,
    h('p', { class: 'small muted' }, '先頭の globs で、どのファイルのためのルールかを決めます（例: "**/*.py"。"**/*" ならすべて）。毎回の指示に入るので、短く、AI が推測できないことだけを書くのがおすすめです。'),
    h('div', { class: 'row' }, save, h('button', { onclick: () => { ruleDraft = null; render(); } }, 'やめる'), msg));
}

async function rulesView(show) {
  const d = await api('GET', '/api/rules');
  const msg = h('span', { class: 'small' });
  const act = (f) => async () => { try { await f(); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const sharedCard = (r) => h('div', { class: 'card' },
    h('div', { class: 'row spread' }, ruleTitle(r), h('span', { class: 'small muted' }, `対象: ${filesOf(r)}`)), ruleBody(r, 'shared'),
    h('div', { class: 'row' }, h('button', { onclick: () => editRule({ name: r.name, text: r.text, replace: true, title: `共通のルール「${r.name}」を直す` }) }, '直す'),
      twoPress('外す', '共通のルールから消す（元に戻せません）', async () => { await api('POST', '/api/rule-remove', { name: r.name }); render(); }, 'danger')));
  const sample = (r) => h('div', { class: 'proposal' }, h('div', { class: 'row spread' }, ruleTitle(r), r.added ? h('span', { class: 'small ok' }, '✓ 同じ名前のルールがあります')
    : h('div', { class: 'row' }, h('button', { class: 'primary', onclick: act(() => api('POST', '/api/rule-save', { name: r.name, text: r.text })) }, '共通のルールに加える'),
      h('button', { onclick: () => editRule({ name: r.name, text: r.text, replace: false, title: `ひな形「${r.name}」を直して加える` }) }, '直してから加える'))), ruleBody(r, 'library'));
  show(h('h1', {}, 'ルール'),
    h('p', { class: 'muted small' }, 'コードの書き方やフォルダ構成の決まりを、言語ごとに書いておく場所です。ここにあるルールは全プロジェクト共通で、作業フォルダに対象のファイルがあると、役への指示に自動で入ります。プロジェクトごとの変更や追加は、各プロジェクトの「設定と取り込み」でできます。変更は、次に始める実行から効きます。'),
    ruleEditor(''),
    h('div', { class: 'row spread' }, h('h2', {}, '共通のルール'), h('button', { onclick: () => editRule({ name: '', text: NEW_RULE, replace: false, title: '共通のルールを新しく書く' }) }, '新しく書く')), msg,
    d.shared.length ? d.shared.map(sharedCard) : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'まだありません。下のひな形から選ぶか、新しく書けます。')),
    h('h2', {}, 'ひな形'), h('div', { class: 'card' }, h('p', { class: 'small muted' }, '各言語の公式の指針などを元に短くまとめたものです。加えるまでは使われません。加えたあとで自由に直せます。'), d.library.map(sample)),
    h('h2', {}, 'この Mac にあるルールから'), h('div', { class: 'card' }, h('p', { class: 'small muted' }, 'rulesync、Claude Code、Codex のルールのフォルダにある Markdown を読むだけで、元のファイルは変えません。'),
      !localRuleList ? h('button', { onclick: act(async () => { localRuleList = (await api('GET', '/api/rules-local')).found; }) }, '一覧を見る')
        : !localRuleList.length ? h('p', { class: 'small' }, '見つかりませんでした。')
          : h('table', {}, h('tr', {}, h('th', {}, 'ファイル'), h('th', {}, '対象'), h('th')), localRuleList.map((r) => h('tr', {}, h('td', {}, h('b', {}, r.file), h('div', { class: 'small muted' }, r.place), h('div', { class: 'small' }, r.description)), h('td', { class: 'small' }, filesOf(r)),
            h('td', {}, h('button', { onclick: act(async () => { const t = await api('GET', `/api/rule-local?place=${enc(r.place)}&file=${enc(r.file)}`); editRule({ name: r.name, text: t.text, replace: false, title: `${r.file} を元に、共通のルールを加える` }); }) }, '開いて加える')))))));
  return 0;
}

/** One project's rules, in its settings tab: what the next run gets and why, the project's own versions, free notes. */
async function projectRulesCard(name) {
  const d = await api('GET', `/api/project-rules?project=${enc(name)}`);
  const K = `rules|${name}|`;
  const msg = h('span', { class: 'small', role: 'status' });
  const post = async (path, body) => { try { await api('POST', path, { project: name, ...body }); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const choice = (r) => {
    const s = h('select', { 'aria-label': `${r.name} の使い方` }, h('option', { value: 'auto' }, '自動'), h('option', { value: 'always' }, 'いつも使う'), h('option', { value: 'never' }, '使わない'));
    s.value = r.choice;
    s.addEventListener('change', () => { s.blur(); post('/api/rule-choice', { name: r.name, choice: s.value }); });
    return s;
  };
  const edit = (r) => (r.layer === 'project'
    ? [h('button', { onclick: () => editRule({ project: name, name: r.name, text: r.text, replace: true, title: `このプロジェクトのルール「${r.name}」を直す` }) }, '直す'),
      twoPress('消す', r.replaces ? '消して、共通のルールに戻す' : 'このプロジェクトのルールを消す', () => post('/api/rule-remove', { name: r.name }), 'danger')]
    : h('button', { onclick: () => editRule({ project: name, name: r.name, text: r.text, replace: false, title: `「${r.name}」を、このプロジェクト用に変える（共通のルールは変わりません）` }) }, 'このプロジェクト用に変える'));
  const free = h('textarea', { placeholder: '例: 画面の文言は日本語。設定は UserDefaults に置く。', 'data-keep': `${K}free`, 'aria-label': 'このプロジェクトだけの決まり' }); free.value = d.free;
  const save = h('button', { onclick: async () => { const text = free.value; dropKept(K); await post('/api/project-rules', { text }); } }, '決まりを保存');
  return h('div', {}, ruleEditor(name), h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h2', {}, 'ルール'), h('button', { onclick: () => editRule({ project: name, name: '', text: NEW_RULE, replace: false, title: 'このプロジェクトだけのルールを書く' }) }, 'ルールを足す')),
    h('p', { class: 'small muted' }, `次の実行で渡すものに ✓ が付きます（合わせて約 ${d.chars}文字）。「自動」は、作業フォルダに対象のファイルがあるときだけ渡します。`),
    d.rules.length ? h('table', {}, h('tr', {}, h('th'), h('th', {}, 'ルール'), h('th', {}, '使い方')), d.rules.map((r) => h('tr', {},
      h('td', {}, h('span', { class: r.used ? 'ok' : 'muted', title: r.used ? '渡す' : '渡さない' }, r.used ? '✓' : '－')),
      h('td', {}, ruleTitle(r), h('div', { class: 'small muted' }, `${r.layer === 'project' ? (r.replaces ? '共通のルールをこのプロジェクト用に変えたもの' : 'このプロジェクトだけのルール') : '共通のルール'} ・ ${r.why}`), ruleBody(r, name), h('div', { class: 'row' }, edit(r))),
      h('td', {}, choice(r)))))
      : h('p', { class: 'small muted' }, '共通のルールはまだありません。', h('a', { href: '#/rules' }, 'ルールの画面'), 'で、言語ごとのひな形から加えられます。'),
    h('h3', {}, 'このプロジェクトだけの決まり'), free,
    h('div', { class: 'row' }, save, h('span', { class: 'small warn', 'data-unsaved': K, hidden: true }, '保存していない変更があります'), msg)));
}
