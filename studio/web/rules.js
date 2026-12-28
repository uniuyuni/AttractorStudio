// AttractorStudio GUI, part 6: the person's rules (coding conventions and folder structure per language), shared by all
// projects and per project. Uses the helpers of the other files. No innerHTML.
'use strict';

/** The rule being written: { project (absent = shared), library (a sample), name, text, replace, title }. Survives the page's refresh. */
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
    try { await api('POST', '/api/rule-save', { ...(project ? { project } : {}), ...(d.library ? { library: true } : {}), name: d.name, text: d.text, replace: d.replace }); ruleDraft = null; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  } }, '保存する');
  return h('div', { class: 'card', id: 'rule-editor' }, h('h3', { class: 'flat' }, d.title),
    h('label', {}, '名前'), name, h('label', {}, '中身'), text,
    h('p', { class: 'small muted' }, '先頭の globs で、どのファイルのためのルールかを決めます（例: "**/*.py"。"**/*" ならすべて）。毎回の指示に入るので、短く、AI が推測できないことだけを書くのがおすすめです。'),
    h('div', { class: 'row' }, save, h('button', { onclick: () => { ruleDraft = null; render(); } }, 'やめる'), msg));
}

/** The person's standing instructions, the studio's counterpart of a global AGENTS.md. */
function instructionsCard(saved) {
  const K = 'instructions|';
  const text = h('textarea', { rows: '8', 'data-keep': `${K}text`, 'aria-label': '全体の指示', placeholder: '例:\n- 報告と画面の文言は日本語で書く。\n- 新しいライブラリを足す前に、標準の機能でできないかを確かめる。' }); text.value = saved;
  const msg = h('span', { class: 'small', role: 'status' });
  const save = h('button', { onclick: async () => { const t = text.value; try { await api('POST', '/api/instructions', { text: t }); dropKept(K); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } } }, '全体の指示を保存');
  return h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, '全体の指示'), h('a', { href: '#/instructions' }, 'studio が役に渡している指示を読む →')),
    h('p', { class: 'small muted' }, 'AGENTS.md にあたるものです。言語やファイルに関係なく、全プロジェクトの役に渡します。点検や監査にも効きます。毎回の指示に入るので、短いほど確実です（上限 8000文字）。'), text,
    h('div', { class: 'row' }, save, h('span', { class: 'small warn', 'data-unsaved': K, hidden: true }, '保存していない変更があります'), msg));
}

/** To read only: everything the studio itself tells the roles, in the order they get it. */
async function instructionsView(show) {
  const d = await api('GET', '/api/system-prompts');
  const NAMES = { 'verifier.md': '点検の指摘を確かめるとき', 'auditor.md': '監査するとき', 'builder-first.md': '1巡目', 'builder-next.md': '2巡目から', 'coder.md': 'コードを書くとき', 'coder-fix.md': 'レビューの指摘を直すとき', 'council-member.md': '1回目の回答', 'council-critique.md': '他の答えを読んだあと' };
  const list = (points) => h('ul', {}, points.map((x) => h('li', {}, x)));
  const original = (key, ...body) => h('details', { 'data-key': `sys|${key}|en` }, h('summary', { class: 'small' }, '実際に渡す原文（英語）'), body);
  const prompt = (p, many) => h('div', {}, many ? h('h4', {}, NAMES[p.file] || p.file) : null,
    p.summary ? [p.summary.current ? null : h('p', { class: 'warn small' }, 'この要点を書いたあとに原文が変わりました。違うところは原文が正しいです。'), list(p.summary.points)] : null, original(p.file, h('pre', {}, p.text)));
  const box = (key, title, ...body) => h('details', { class: 'card', 'data-key': `sys|${key}` }, h('summary', {}, title), body);
  show(crumbs(['ルール', '#/rules'], ['studio が役に渡している指示']), h('h1', {}, 'studio が役に渡している指示'),
    h('p', { class: 'muted small' }, 'この画面は読むだけです。作業フォルダの外に出られないことや通信の制限は、この文章ではなく別の仕組みで守っています。一方、判定の正直さと、結果をプログラムが読み取るための書式は、この文章に頼っています。変えたいことは、ルールの画面の「全体の指示」に書いてください。'),
    h('div', { class: 'card' }, h('h3', { class: 'flat' }, '役が受け取る順番'), h('ol', { class: 'small' }, ['固定のルール', '全体の指示（自分で書いたもの）', 'ルール（共通とプロジェクト）', 'スキル', '学び', '環境の説明と、途中経過の書き方', '役への指示', '最後の念押し'].map((x) => h('li', {}, x))),
      h('p', { class: 'small muted' }, '役によっては、ルール、スキル、学びが入りません。公式ページを調べる役と学びをまとめる役には、役への指示だけを渡します。')),
    box('fixed', '固定のルール（すべてに優先）', h('p', { class: 'small muted' }, '日本語訳です。'), markdown(d.fixedJa), original('fixed', markdown(d.fixed))),
    box('env', '環境の説明と、途中経過の書き方', list(['通信はできない。作業フォルダの外には、一時フォルダも含めて書けない。', '下書きや実験は作業フォルダの中の .studio-tmp/ に置き、あとで片付ける。', '通信しようとして止まるコマンドは、中身のコマンドを直接動かし、報告に書く。', 'ファイルは編集の道具で変える。短いコマンドを1つずつ動かし、出力も短くする。', 'プロジェクトのルールにある道具だけを使い、この Mac にたまたま入っているものに頼らない。', '仕事の区切りごとに「いま:」で始まる日本語1文を書く。実行中の画面に出る。']), original('env', markdown(d.environment), markdown(d.progress))),
    h('h2', {}, '役への指示'), h('p', { class: 'small muted' }, '役には英語で渡しています。ここには日本語の要点を出し、全文は「実際に渡す原文」で読めます。'),
    d.roles.filter((r) => r.prompts.length).map((r) => box(r.id, h('span', {}, h('b', {}, r.name), h('span', { class: 'small muted' }, ` ${r.purpose}`)), r.prompts.map((p) => prompt(p, r.prompts.length > 1)))));
  return 0;
}

async function rulesView(show) {
  const d = await api('GET', '/api/rules');
  const msg = h('span', { class: 'small' });
  const act = (f) => async () => { try { await f(); render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
  const sharedCard = (r) => h('div', { class: 'card' },
    h('div', { class: 'row spread' }, ruleTitle(r), h('span', { class: 'small muted' }, `対象: ${filesOf(r)}`)), ruleBody(r, 'shared'),
    h('div', { class: 'row' }, h('button', { onclick: () => editRule({ name: r.name, text: r.text, replace: true, title: `共通のルール「${r.name}」を直す` }) }, '直す'),
      twoPress('外す', '共通のルールから消す（元に戻せません）', async () => { await api('POST', '/api/rule-remove', { name: r.name }); render(); }, 'danger')));
  const ORIGIN = { changed: '直したひな形', own: '自分で作ったひな形' };
  const drop = (r) => async () => { await api('POST', '/api/rule-remove', { library: true, name: r.name }); render(); };
  const sample = (r) => h('div', { class: 'proposal' }, h('div', { class: 'row spread' }, ruleTitle(r), h('span', { class: 'small muted' }, ORIGIN[r.origin])), ruleBody(r, 'library'),
    h('div', { class: 'row' }, r.added ? h('span', { class: 'small ok' }, '✓ 同じ名前の共通のルールがあります')
      : [h('button', { class: 'primary', onclick: act(() => api('POST', '/api/rule-save', { name: r.name, text: r.text })) }, '共通のルールに加える'),
        h('button', { onclick: () => editRule({ name: r.name, text: r.text, replace: false, title: `ひな形「${r.name}」を直して共通のルールに加える（ひな形は変わりません）` }) }, '直してから加える')],
      h('button', { onclick: () => editRule({ library: true, name: r.name, text: r.text, replace: true, title: `ひな形「${r.name}」を直す` }) }, 'ひな形を直す'),
      r.origin === 'changed' ? twoPress('元に戻す', '直した内容を捨てて、元のひな形に戻す', drop(r), 'danger') : r.origin === 'own' ? twoPress('消す', 'このひな形を消す（元に戻せません）', drop(r), 'danger') : null));
  show(crumbs(['ルール']), h('h1', {}, 'ルール'),
    h('p', { class: 'muted small' }, 'コードの書き方やフォルダ構成の決まりを、言語ごとに書いておく場所です。ここにあるルールは全プロジェクト共通で、作業フォルダに対象のファイルがあると、役への指示に自動で入ります。プロジェクトごとの変更や追加は、各プロジェクトの「設定と取り込み」でできます。変更は、次に始める実行から効きます。'),
    instructionsCard(d.instructions),
    ruleEditor(''),
    h('div', { class: 'row spread' }, h('h2', {}, '共通のルール'), h('button', { onclick: () => editRule({ name: '', text: NEW_RULE, replace: false, title: '共通のルールを新しく書く' }) }, '新しく書く')), msg,
    d.shared.length ? d.shared.map(sharedCard) : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'まだありません。下のひな形から選ぶか、新しく書けます。')),
    h('div', { class: 'row spread' }, h('h2', {}, 'ひな形'), h('button', { onclick: () => editRule({ library: true, name: '', text: NEW_RULE, replace: false, title: 'ひな形を新しく作る' }) }, 'ひな形を新しく作る')), h('div', { class: 'card' }, h('p', { class: 'small muted' }, '各言語の公式の指針などを元に短くまとめたものです。加えるまでは使われません。ひな形そのものも直せます。すでに加えたルールは、ひな形を直しても変わりません。'), d.library.map(sample)),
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
