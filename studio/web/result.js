/* The result of a finished run: the report for the person, and what to do with its branch (take it in, push). */

const VERDICT_JA = { pass: '合格', partial: '一部だけ', fail: '不合格', unverifiable: '確かめられず' };
const sizeText = (c) => `${c.files} ファイル、追加 ${c.added} 行、削除 ${c.removed} 行`;

const SCENARIO_JA = { pass: '通った', fail: '通らない', unverifiable: '試せなかった', 'beyond-spec': '仕様の外', flawed: '場面のほうがおかしい' };

/** The usage scenarios of a run, for the person to read at any time. No role but the auditor is given them. */
function scenariosCard(list) {
  if (!list?.length) return null;
  return h('div', { class: 'card' }, h('details', { 'data-key': 'scenarios' }, h('summary', {}, `利用場面（${list.length} 個。作る役には見せていません）`),
    h('p', { class: 'small muted' }, '場面役が、仕様と基準だけを読んで書いたものです。監査役だけが受け取り、完成品で試します。'),
    list.map((x) => h('div', {}, h('h3', {}, `${x.id}. ${x.title}`), h('p', { class: 'small' }, h('b', {}, 'すること: '), x.steps), h('p', { class: 'small' }, h('b', {}, '期待: '), x.expect)))));
}

function reportCard(r, status, explain) {
  const list = (title, rows, cls = '') => (rows.length ? h('div', {}, h('h3', {}, title), h('ul', { class: cls }, rows.map((x) => h('li', {}, x)))) : null);
  const whole = r.passed === r.total;
  const head = explain ? explain.title + '。' : status === 'done' ? `必須の ${r.total} 項目がすべて合格です。` : `まだ完了していません。必須の ${r.total} 項目のうち、合格は ${r.passed} 項目です。`;
  return h('div', { class: 'card report' }, h('h2', {}, '結果レポート'),
    h('p', {}, h('b', { class: status === 'done' ? 'ok' : 'warn' }, status === 'done' || !whole ? head : `必須の ${r.total} 項目は合格していますが、まだ完了していません。`)),
    r.upToDate ? null : h('p', { class: 'warn' }, 'このレポートは、最後に監査した版のものです。そのあとの変更は、まだ誰も確かめていません。'),
    r.summary ? h('p', {}, r.summary) : null,
    h('table', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '判定'), h('th', {}, '確かめたこと')), r.items.map((i) => h('tr', {},
      h('td', {}, i.text, i.required ? null : h('span', { class: 'small muted' }, '（必須ではない）')), h('td', { class: i.verdict === 'pass' ? 'ok' : 'warn' }, VERDICT_JA[i.verdict] || i.verdict),
      h('td', { class: 'small' }, i.note || h('details', { 'data-key': `evidence|${r.auditFile}|${i.id}` }, h('summary', { class: 'muted' }, '監査役の記録（英語）'), i.evidence))))),
    list('前の指摘のうち、直ったもの', r.fixed), list('残っている指摘', r.left), list('確かめられなかったこと', r.unchecked),
    list('最後まで進まなかった工程', r.gaps, 'warn'),
    list('作る役が選んだ進め方（おまかせ）', r.approach || []),
    r.scenarios ? h('div', {}, h('h3', {}, `利用場面 ${r.scenarios.passed}/${r.scenarios.total}`), h('p', { class: 'small muted' }, '作る役には見せずに、監査役が完成品で試した場面です。'),
      h('ul', {}, r.scenarios.rows.map((x) => h('li', {}, h('b', { class: x.result === 'pass' ? 'ok' : x.result === 'fail' ? 'warn' : 'muted' }, SCENARIO_JA[x.result] || x.result), ' ', x.title, x.note ? h('span', { class: 'small muted' }, ` ${x.note}`) : null)))) : null,
    r.plain ? null : h('p', { class: 'small muted' }, 'この実行は、日本語のレポートに対応する前のものなので、指摘が英語のままです。次の実行からは日本語で出ます。'),
    h('p', { class: 'small muted' }, [r.change ? `変更: ${sizeText(r.change)}（コミット ${r.change.commit.slice(0, 8)}）` : null, `費用 ${usd(r.costUsd)}`, `${r.rounds} 巡`, `役が動いた時間 ${r.minutes} 分`, `元の記録は「くわしい記録」の ${r.auditFile}`].filter(Boolean).join(' ・ ')));
}

/** Changes to protected files: none of them is in the work; what the roles wanted is on record. */
function heldCard(held) {
  if (!held?.length) return null;
  const files = [...new Set(held.flatMap((x) => x.files))];
  return h('div', { class: 'card' }, h('h2', {}, '守るファイルへの変更を、元に戻しました'),
    h('p', {}, `役が、守るファイル ${files.length} 件を変えようとしました。この実行の成果には入っていません。`),
    h('ul', { class: 'small' }, files.slice(0, 20).map((x) => h('li', {}, h('code', {}, x))), files.length > 20 ? h('li', { class: 'muted' }, `ほか ${files.length - 20} 件`) : null),
    h('p', { class: 'small muted' }, `変えようとした内容は、下の「報告と監査」の ${held.map((x) => x.patch).join('、')} で読めます（git apply で取り込める形です）。必要な変更かどうかを読んで決めてください。`));
}

/** What the person can open, built from the accepted version. */
function productCard(name, id, p) {
  if (!p) return null;
  const b = p.built; const msg = h('span', { class: 'err', role: 'status' });
  const act = (f) => async () => { msg.textContent = ''; try { await f(); render(); } catch (e) { msg.textContent = e.message; } };
  const go = (label) => h('button', { onclick: act(async () => { await api('POST', '/api/product', { project: name, id }); }) }, label);
  return h('div', { class: 'card' }, h('h2', {}, 'アプリ'),
    !p.command && !b ? h('p', { class: 'small' }, 'この実行は、コードを直してテストするところまでです。アプリも作るには、', h('a', { href: `#/p/${enc(name)}/settings` }, 'プロジェクトの設定'), 'の「アプリを作るコマンド」に、いつものコマンドを書いてください。') : null,
    p.building ? h('p', { role: 'status' }, 'アプリを作っています…（数分かかることがあります）')
      : b?.ok ? h('div', {}, h('p', { class: 'ok' }, `✓ ${b.isApp ? 'アプリができています' : 'コマンドは成功しましたが、.app は見つかりませんでした。作業した場所です'}${b.version ? `: ${b.version}` : ''}`),
        h('p', { class: 'small' }, h('code', {}, b.path)), h('p', { class: 'small muted' }, `コミット ${b.commit.slice(0, 8)} から作りました。/Applications には入れていません。`),
        h('div', { class: 'row' }, h('button', { class: 'primary', onclick: act(() => api('POST', '/api/product-show', { project: name, id })) }, 'Finder で表示'), p.command ? go('作り直す') : null))
        : b ? h('div', {}, h('p', { class: 'warn' }, 'アプリを作れませんでした。コードの直しとは別の、組み立ての失敗のこともあります。'), h('details', { 'data-key': `product|${name}|${id}` }, h('summary', { class: 'small' }, 'コマンドの出力'), h('pre', {}, b.log)), p.command ? go('もう一度作る') : null)
          : p.command ? go('アプリを作る') : null, msg);
}

/** What git answered to a push, until the page is left. */
const pushSaid = {};

function branchCard(name, id, w, toCheck = false) {
  const t = w.taken;
  const open = w.from && w.commits && !t;
  if (!open && !t && !w.pushes.length && (w.origin || w.current === (w.from || w.name))) return null;
  const act = (body) => async () => { await api('POST', '/api/run-branch', { project: name, id, ...body }); render(); };
  const squash = h('input', { type: 'checkbox' });
  const o = t ? null : w.origin; // the run worked in a copy, and the person's folder has not taken it in
  const back = !o && w.from && w.current === w.name ? twoPress(`「${w.from}」に戻る`, () => `取り込まずに「${w.from}」へ切り替える`, act({ action: 'back' }), 'quiet') : null;
  const HOW = { forward: 'そのまま', merge: '両方の変更を合わせて', squash: '1つのコミットにまとめて' };
  const key = `${name}|${id}`;
  return h('div', { class: 'card' }, h('h2', {}, 'できた変更をどうするか'),
    o ? h('p', { class: 'small' }, `この実行は、元のフォルダの写しで作業しました。変更は写しのブランチ「${w.name}」にあり、元のフォルダ（`, h('code', {}, o.dir), '）には、まだ何も入っていません。')
      : h('p', { class: 'small' }, w.from ? `この実行の変更は、ブランチ「${w.name}」にあります。` : `この実行の変更は、ブランチ「${w.name}」に直接入っています。`, w.current === w.name ? '' : `いま作業フォルダは「${w.current || 'ブランチなし'}」にいます。`),
    o ? h('p', { class: 'small muted' }, '写しの場所: ', h('code', {}, o.copy)) : null,
    t ? h('p', { class: 'small ok' }, `✓ 「${t.into}」に${HOW[t.how]}取り込みました。「${w.name}」は残してあります。`) : null,
    t && t.undo && t.before !== t.after ? h('p', { class: 'small muted' }, '取り消したいとき（push する前だけ）は、ターミナルで: ', h('code', {}, `git switch ${t.into} && git reset --hard ${t.before.slice(0, 12)}`)) : null,
    w.from && !w.commits && !t ? h('p', { class: 'small ok' }, `✓ 変更はすべて「${w.from}」に入っています。`) : null,
    open ? h('div', {}, h('h3', {}, o ? `元のフォルダの「${o.branch}」に取り込む` : `「${w.from}」に取り込む`),
      h('p', { class: 'small' }, `「${o ? o.branch : w.from}」にまだ無い変更: コミット ${w.commits} 件（${sizeText(w.size)}）`),
      o && o.there && o.behind ? h('p', { class: 'small warn' }, `写しを作ったあとに、元の「${o.branch}」が ${o.behind} 件進んでいます。両方の変更を合わせるので、取り込んだ後に一度テストしてください。ぶつかるときは、取り込まずに元へ戻します。`) : null,
      w.behind ? h('p', { class: 'small warn' }, `「${w.from}」も ${w.behind} 件進んでいます。両方の変更を合わせるので、取り込んだ後に一度テストしてください。ぶつかるときは、取り込まずに元へ戻します。`) : null,
      w.checked ? null : h('p', { class: 'small warn' }, toCheck ? '確かめられなかった項目が残っています。アプリを触って確かめてからが安心です。' : 'この実行は完了していません。まだ確かめていない変更も入ります。'),
      o && !o.there ? h('p', { class: 'small warn' }, `元のフォルダか、そのブランチ「${o.branch}」が見つからないので、取り込めません。変更は写しに残っています。`)
        : o && !o.clean ? h('p', { class: 'small warn' }, '元のフォルダに未コミットの変更があるので、取り込めません。先にコミットするか、元に戻してください。')
        : o && o.current !== o.branch ? h('p', { class: 'small warn' }, `元のフォルダが、いま「${o.current || 'ブランチなし'}」にいるので、取り込めません。「${o.branch}」に切り替えてください。`)
        : w.clean ? h('div', {}, h('label', { class: 'check' }, squash, '1つのコミットにまとめる（途中の細かいコミットを残さない）'),
        h('div', { class: 'row' }, twoPress(o ? '元のフォルダに取り込む' : `「${w.from}」に取り込む`, () => `${w.checked ? '' : '確かめていない変更ごと、'}${o ? '元のフォルダの' : ''}「${o ? o.branch : w.from}」を書き換える（もう一度押すと取り込みます）`, () => act({ action: 'merge', head: w.head, fromHead: w.fromHead, squash: squash.checked, ...(w.checked ? {} : { unchecked: true }) })(), w.checked ? 'primary' : 'danger'), back))
        : h('p', { class: 'small warn' }, '作業フォルダに未コミットの変更があるので、取り込めません。先にコミットするか、元に戻してください。')) : back && w.clean ? h('div', { class: 'row' }, back) : null,
    w.pushes.length ? h('div', {}, h('h3', {}, 'リモートに送る（push）'), w.pushes.map((p) => h('div', { class: 'push' },
      h('p', { class: 'small' }, h('b', {}, `「${p.branch}」`), ` → ${p.remote} の「${p.remoteBranch}」${p.isNew ? '（リモートに新しく作ります）' : ''} `, h('code', {}, p.url)),
      p.ahead ? h('details', { class: 'small', 'data-key': `push|${key}|${p.branch}` }, h('summary', {}, `送るコミット ${p.ahead} 件`), h('ul', {}, p.subjects.map((x) => h('li', {}, x)), p.ahead > p.subjects.length ? h('li', { class: 'muted' }, `ほか ${p.ahead - p.subjects.length} 件`) : null)) : null,
      p.behind ? h('p', { class: 'small warn' }, `リモートに、手元に無いコミットが ${p.behind} 件あります。先に git pull してください。`)
        : p.hook ? h('p', { class: 'small warn' }, 'push の前に動く設定（pre-push フック）があるので、ターミナルで送ってください: ', h('code', {}, `git push ${p.remote} ${p.branch}:${p.remoteBranch}`))
          : twoPress(`「${p.branch}」を push`, () => `${p.remote} の「${p.remoteBranch}」へ送る（元に戻しにくい操作です）`, async () => {
            const r = await api('POST', '/api/run-push', { project: name, id, branch: p.branch, head: p.head, remote: p.remote, url: p.url, remoteBranch: p.remoteBranch });
            pushSaid[key] = { branch: p.branch, text: r.said }; render();
          }, '')))) : null,
    pushSaid[key] ? h('div', { role: 'status' }, h('p', { class: 'small ok' }, `✓ 「${pushSaid[key].branch}」を push しました。リモートの答え:`), h('pre', {}, pushSaid[key].text)) : null);
}
