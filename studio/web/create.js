/* The page for a new project: made from a wish or a specification, or from a folder that is there already. */

/** One page for a new project. The tab says where it starts from (something to make, or a folder that is there already); name, rules, way of working and tools are the same for both and stand below. */
async function newView(show, tab = '') {
  let importing = tab === 'import';
  const def = await api('GET', '/api/defaults');
  const o = def.options;
  const f = {
    name: h('input', { type: 'text', placeholder: '例: color-enhancer（英小文字・数字・ハイフン）' }),
    title: h('input', { type: 'text', maxlength: '60', placeholder: '任意。画面に出す名前（日本語可、あとから変えられます）' }),
    folder: h('input', { type: 'text', placeholder: `任意。絶対パス。空なら ${def.workBase}/<名前> に新しく作ります` }),
    wish: h('textarea', { placeholder: '任意。作りたいもの、直したいこと（ざっくりで構いません）。書くと、聞き取り役が仕様と合格基準の草案を書き、あなたが直して承認します。' }),
    spec: h('textarea', { placeholder: '任意。何を作るか。入力、出力、守るべきこと、作ってはいけないもの。書きかけでも構いません。' }),
    rules: h('textarea', { placeholder: '任意。このプロジェクトだけの決まり（使う言語や道具、テストの流儀など）。' }),
    build: ownModelSelect(def, '', def.roles.build), coder: ownModelSelect(def, '', def.roles.coder ?? def.roles.build), audit: ownModelSelect(def, '', def.roles.audit),
    single: h('input', { type: 'checkbox', checked: o.singleBuilder }), specReview: h('input', { type: 'checkbox', checked: o.specReview }), council: h('input', { type: 'checkbox', checked: o.council !== false }), codeReview: h('input', { type: 'checkbox', checked: o.codeReview }),
    cap: h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(o.maxCostUsd) }),
    rounds: h('input', { type: 'number', class: 'narrow', min: '1', max: '10', step: '1', value: String(o.maxRounds) }),
    allowRead: h('textarea', { class: 'short' }), cmds: h('input', { type: 'text', value: o.requireCmds.join(', ') }),
  };
  f.preset = presetSelect(def, '', { build: f.build, coder: f.coder, audit: f.audit });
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
  const specFile = readButton('.md,.txt', (t) => { f.spec.value = t; plan(); });
  const err = h('p', { class: 'err' });
  const imp = importForm(def, f.name);
  const critFile = readButton('.json', (t) => {
    try { const c = JSON.parse(t); rows.replaceChildren(); for (const it of c.items || []) addRow(it); err.textContent = ''; plan(); } catch (e) { err.textContent = 'criteria.json を読めません: ' + e.message; }
  });
  const items = () => [...rows.children].map((tr) => { const i = tr.querySelectorAll('input'); return { id: i[0].value.trim(), text: i[1].value.trim(), how: i[2].value.trim(), required: i[3].checked }; }).filter((x) => x.id || x.text);

  // What pressing the button will do, from what is filled in: said before it is pressed.
  const what = h('span', { class: 'small' });
  const submit = h('button', { class: 'primary' }, 'プロジェクトを作成');
  let armed = false;
  const plan = () => {
    armed = false;
    const wish = !!f.wish.value.trim(); const spec = !!f.spec.value.trim(); const crit = items().length > 0;
    what.className = 'small muted';
    if (wish && spec && crit) { what.textContent = '仕様と合格基準でプロジェクトを作り、聞き取り役が要望をもとに仕様を詰めた草案を書きます。草案を承認するまでは、書いた仕様のまま作ることもできます。'; submit.textContent = '作成して草案を作る'; }
    else if (wish && spec) { what.textContent = '書きかけの仕様と要望から、聞き取り役が仕様と合格基準の草案を書きます。直して承認すると作れるようになります。'; submit.textContent = '作成して草案を作る'; }
    else if (wish) { what.textContent = '要望から、聞き取り役が仕様と合格基準の草案を書きます。直して承認すると作れるようになります。'; submit.textContent = '作成して草案を作る'; }
    else if (spec && crit) { what.textContent = '仕様と合格基準でプロジェクトを作ります。すぐに「実行する」で作れます。'; submit.textContent = 'プロジェクトを作成'; }
    else if (spec) { what.textContent = '合格基準が無いときは、要望も書いてください（聞き取り役が合格基準を作ります）。'; what.className = 'small warn'; submit.textContent = 'プロジェクトを作成'; }
    else { what.textContent = '要望か仕様のどちらか（両方でも）を書いてください。'; what.className = 'small muted'; submit.textContent = 'プロジェクトを作成'; }
  };
  for (const el of [f.wish, f.spec]) el.addEventListener('input', plan);
  rows.addEventListener('input', plan);
  plan();

  const options = () => ({
    preset: f.preset.value, buildModel: f.build.value.trim(), coderModel: f.coder.value.trim(), auditModel: f.audit.value.trim(), singleBuilder: f.single.checked, specReview: f.specReview.checked, codeReview: f.codeReview.checked, council: f.council.checked,
    maxCostUsd: Number(f.cap.value), maxRounds: Number(f.rounds.value),
    allowRead: f.allowRead.value.split('\n').map((x) => x.trim()).filter(Boolean), requireCmds: f.cmds.value.split(',').map((x) => x.trim()).filter(Boolean),
    toolkits: f.kits.filter((k) => k.box.checked).map((k) => k.name),
  });

  submit.addEventListener('click', async () => {
    const wish = f.wish.value.trim();
    if (wish && !armed) { armed = true; submit.textContent = '作成して、' + payAsk((def.presets.find((p) => p.id === f.preset.value) || def).pay.draft, '1', '草案を作る'); return; }
    const its = items();
    const name = f.name.value.trim();
    const body = {
      name, title: f.title.value, folder: f.folder.value.trim(), wish, spec: f.spec.value, rules: f.rules.value,
      criteria: its.length ? JSON.stringify({ schema: 1, title: name || 'project', items: its }) : '',
      options: options(), consulted: consult.talked(),
    };
    submit.disabled = true; err.textContent = '';
    try {
      const r = await api('POST', '/api/projects-new', body);
      if (r.define) {
        try { await api('POST', '/api/next', { project: name, proposal: { playbook: 'define', title: '案件定義', request: wish, maxCostUsd: 1 } }); }
        catch (e) { flash = `プロジェクトは作りましたが、草案の作成を始められませんでした: ${e.message}（「実行する」で案件定義を選ぶと始められます）`; }
      }
      location.hash = `#/p/${encodeURIComponent(name)}`;
      renderSide();
    } catch (e) { err.textContent = e.message; submit.disabled = false; plan(); }
  });

  const register = h('button', { class: 'primary' }, '写して登録する');
  imp.inPlace.addEventListener('change', () => { register.textContent = imp.inPlace.checked ? 'このフォルダで登録する' : '写して登録する'; });
  const busy = h('span', { class: 'small muted' });
  register.addEventListener('click', async () => {
    register.disabled = true; err.textContent = ''; busy.textContent = imp.inPlace.checked ? '登録しています…' : '写しています（大きいフォルダは数分）…';
    try {
      const r = await api('POST', '/api/import', { ...imp.values(), name: f.name.value.trim(), title: f.title.value, rules: f.rules.value, options: options() });
      location.hash = `#/p/${enc(r.project.name)}`;
      renderSide();
    } catch (e) { err.textContent = e.message; register.disabled = false; }
    busy.textContent = '';
  });

  // The suggested tools are for something new; a folder brought in starts without them. What the person typed stays.
  const suggested = [[f.allowRead, o.allowRead.join('\n')], [f.cmds, o.requireCmds.join(', ')]];
  const touched = new Set();
  for (const [el] of suggested) el.addEventListener('input', () => touched.add(el));
  const fresh = h('div', {},
    h('div', { class: 'card' }, h('h2', {}, '場所'), h('label', {}, '作業フォルダ'), h('div', { class: 'row field-row' }, f.folder, chooseButton(f.folder, { message: '作業フォルダを選んでください（新しく作ることもできます）' })),
      h('p', { class: 'small muted' }, `空なら新しく作ります。既にファイルがあるフォルダを指定すると、写さずにそのまま使います（実行の前に git の状態を確かめ、今のブランチにコミットを積みます）。記録は ${def.workBase}/<名前>-studio-runs に入ります。`)),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', {}, '作りたいもの'), h('div', { class: 'grow' }, what)), h('label', {}, '要望'), f.wish,
      h('div', { class: 'row spread' }, h('label', {}, '仕様'), specFile), f.spec),
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, '合格基準'), critFile),
      h('p', { class: 'small muted' }, '「完了」の意味です。監査役が1項目ずつ、確かめ方に書いた方法で判定します。必須の項目がすべて合格すると完了です。要望を書いたときは空でも構いません（聞き取り役が書きます）。'),
      h('table', { class: 'crit' }, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, '内容'), h('th', {}, '確かめ方'), h('th', {}, '必須'), h('th'))), rows),
      h('button', { onclick: () => addRow() }, '行を追加')));
  const consult = await consultCard(def.pay, {
    read: () => ({ name: f.name.value, title: f.title.value, wish: f.wish.value, spec: f.spec.value, criteria: items() }),
    write: (d) => {
      for (const k of ['name', 'title', 'wish', 'spec']) if (d[k] !== undefined) f[k].value = d[k];
      if (d.criteria) { rows.replaceChildren(); for (const it of d.criteria.length ? d.criteria : [undefined]) addRow(it); }
      plan();
    },
  });
  fresh.prepend(consult.el);
  const nav = h('div');
  /** Only shows and hides: what is written in either tab stays when the person looks at the other. */
  const pick = (to) => {
    importing = to;
    fresh.hidden = submit.hidden = to; imp.el.hidden = register.hidden = !to;
    for (const [el, value] of suggested) if (!touched.has(el)) el.value = to ? '' : value;
    nav.replaceChildren(tabs('#/new', [['', '新規作成'], ['import', 'フォルダを取り込む']], to ? 'import' : ''));
    err.textContent = '';
  };
  nav.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    history.replaceState(null, '', a.getAttribute('href'));
    pick(a.getAttribute('href').endsWith('/import'));
  });
  pick(importing);

  show(crumbs(['新しいプロジェクト']), h('h1', {}, '新しいプロジェクト'), nav, fresh, imp.el,
    h('div', { class: 'card' }, h('h2', {}, '名前'),
      h('label', {}, '名前（フォルダと記録の名前。あとから変えられません）'), f.name, h('label', {}, '表示名'), f.title),
    h('div', { class: 'card' }, h('h2', {}, 'プロジェクトの決まり'), f.rules,
      h('p', { class: 'small muted' }, '言語ごとの書き方やフォルダ構成は、', h('a', { href: '#/rules' }, 'ルールの画面'), 'で共通に決められます。作ったあと、プロジェクトの設定で変えることもできます。')),
    h('div', { class: 'card' }, h('h2', {}, '進め方'),
      h('label', { class: 'check' }, f.single, '1人で作る（オフ: 設計 → コーディング → 独立レビュー → 修正）'),
      h('label', {}, 'モデルの組み合わせ'), f.preset,
      h('div', { class: 'two' }, h('div', {}, h('label', {}, '設計（作る役）のモデル'), f.build), h('div', {}, h('label', {}, 'コーディングのモデル'), f.coder)),
      h('label', {}, '監査のモデル'), f.audit,
      h('label', { class: 'check' }, f.council, '行き詰まったら評議会を開く（横ばい、居座る指摘、後退、設計役の申し出。委員が答え、反証役が弱点を突き、議長が決めます。1回 最大 $3.5、1実行で2回まで）'),
      h('label', { class: 'check' }, f.specReview, '開始前に仕様レビュー（EGM、1回 約2ドル）'),
      h('label', { class: 'check' }, f.codeReview, '監査のあとにもコードレビュー（ponytail、1回 約0.3ドル）'),
      h('div', { class: 'row' }, h('span', {}, '費用の上限（既定）$'), f.cap, h('span', {}, '巡数の上限'), f.rounds)),
    h('div', { class: 'card' }, h('h2', {}, '道具'),
      h('p', { class: 'small muted' }, '役が使う道具です。選んだ道具に要る場所とライブラリの取得先だけを開けます。ホームフォルダは読めないまま、API キーは役のコマンドから見えません。'),
      ...f.kits.map((k) => h('label', { class: 'check' }, k.box, k.detail)),
      h('label', {}, '読み取り専用で見せるフォルダ（道具の置き場。1行に1つ）'), f.allowRead, chooseButton(f.allowRead, { kind: 'any', message: '役に読み取り専用で見せるフォルダを選んでください', start: ' ', put: addLine }),
      h('label', {}, '事前確認で動くことを確かめるコマンド（カンマ区切り）'), f.cmds),
    err, h('div', { class: 'row' }, submit, register, busy));
  return 0;
}

/** The part of the page that is only for a folder that is there already. `name` is filled in from the folder when it is empty. */
function importForm(def, name) {
  const src = h('input', { type: 'text', placeholder: '/Users/you/Projects/App' });
  const req = h('textarea', { class: 'short', placeholder: '任意。最初の点検で見てほしいこと（空なら全体を点検）' });
  const folder = h('input', { type: 'text', placeholder: `任意。写しを置く場所（絶対パス、新しいか空のフォルダ）。空なら ${def.workBase}/<名前>` });
  const inPlace = h('input', { type: 'checkbox' });
  const copyTo = h('div', {}, h('label', {}, '写しを置く場所'), h('div', { class: 'row field-row' }, folder, chooseButton(folder, { message: '写しを置く空のフォルダを選んでください（新しく作ることもできます）' })));
  inPlace.addEventListener('change', () => { copyTo.hidden = inPlace.checked; });
  const info = h('div', { class: 'small' });
  const check = h('button', { onclick: async () => {
    info.textContent = '確かめています…'; info.className = 'small';
    try {
      const r = await api('GET', `/api/import-check?source=${enc(src.value.trim())}`);
      if (!name.value) name.value = r.path.split('/').pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      info.textContent = r.git ? `git のフォルダです。履歴ごと写し、元へのつながり（リモート）は外します。${r.uncommitted ? `未コミットの変更 ${r.uncommitted} 件は写りません（先にコミットしてください）。` : ''}` : `git ではないフォルダです。キャッシュとビルドの出力を除いて写します（約 ${Math.round(r.bytes / 1024 / 1024)} MB）。${r.tooBig ? ' 大きすぎるため写せません。' : ''}`;
    } catch (e) { info.textContent = e.message; info.className = 'err'; }
  } }, '確かめる');
  const el = h('div', {}, h('div', { class: 'card' }, h('h2', {}, '元のフォルダ'),
    h('p', { class: 'small muted' }, `元のフォルダは読むだけで変えません。写しは ${def.workBase}/<名前>（または指定した場所）に置き、役はその写しだけで作業します。登録すると、点検・小さな修正・リファクタリング・テスト追加・構成整理・診断を始められます。`),
    h('div', { class: 'row field-row' }, src, chooseButton(src, { message: '取り込むフォルダを選んでください' }), check), info,
    h('label', { class: 'check' }, inPlace, '写さずに、このフォルダで直接作業する（実行の前に git の状態を確かめ、今のブランチにコミットを積みます。登録したあと「実行する」で、実行ごとに専用のブランチを作る設定にもできます）'), copyTo,
    h('label', {}, '最初の点検で見てほしいこと'), req));
  return { el, inPlace, values: () => ({ source: src.value.trim(), folder: inPlace.checked ? '' : folder.value.trim(), inPlace: inPlace.checked, request: req.value }) };
}
