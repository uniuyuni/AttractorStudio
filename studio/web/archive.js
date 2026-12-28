// AttractorStudio GUI, part 7: taking a project out of the studio (delete, archive) and bringing it back. The project's
// own folder is never touched. Uses the helpers of the other files. No innerHTML.
'use strict';

/** The projects whose "片付ける" is open, and what the studio said about their size (asked once, when opened). */
const leaving = {};
const mb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function leaveCard(name) {
  const d = leaving[name];
  const open = h('button', { onclick: async () => {
    leaving[name] = { asking: true }; render();
    try { leaving[name] = await api('GET', `/api/project-parts?project=${enc(name)}`); } catch (e) { leaving[name] = { error: e.message }; }
    render();
  } }, d ? '調べ直す' : '片付ける…');
  const gone = (text) => { delete leaving[name]; flashArchive = text; if (location.hash === '#/archive') render(); else location.hash = '#/archive'; };
  const box = !d ? null : d.asking ? h('p', { class: 'small' }, '大きさを調べています…') : d.error ? h('p', { class: 'err' }, d.error) : h('div', {},
    h('p', {}, d.workdirExists ? '本体のフォルダは、どちらでもそのまま残ります: ' : '本体のフォルダは、もうありません: ', h('span', { class: 'path' }, d.workdir)),
    d.going ? h('p', { class: 'warn' }, 'いま実行か役が動いているので、終わるか止めるまで片付けられません。') : null,
    h('h3', {}, 'アーカイブ'),
    h('p', { class: 'small' }, `設定と実行の記録（${d.runs} 回分、${mb(d.records)}）を1つのファイルに圧縮して、一覧から外します。いつでも元に戻せます。${d.caches ? `作り直せる一時的な写し（${mb(d.caches)}）は消します。` : ''}`),
    twoPress('アーカイブする', '圧縮して一覧から外す', async (msg) => {
      msg.textContent = '圧縮して、元と照合しています。大きいと数分かかります…';
      const a = await api('POST', '/api/project-archive', { project: name });
      gone(`${name} をアーカイブしました（${mb(a.originalBytes)} → ${mb(a.bytes)}）。`);
    }, '', d.going),
    h('h3', {}, '削除'),
    h('p', { class: 'small' }, `設定、実行の記録、一時的な写し（合わせて ${mb(d.records + d.caches)}）をごみ箱へ移します。ごみ箱を空にするまでは残ります。`),
    twoPress('削除する', '設定と記録をごみ箱へ移す', async () => { const r = await api('POST', '/api/project-delete', { project: name }); gone(`${name} の設定と記録をごみ箱へ移しました: ${r.trash}`); }, '', d.going),
    h('p', { class: 'small muted' }, 'ほかのプロジェクトにも使う学びと、費用の台帳は、どちらでも残ります。'));
  return h('div', { class: 'card' }, h('h2', {}, 'プロジェクトを片付ける'), h('p', { class: 'small muted' }, '本体のフォルダには触らずに、studio の側の設定と記録だけを、アーカイブするか削除します。'), open, box);
}

let flashArchive = null;
async function archiveView(show) {
  const { archives } = await api('GET', '/api/archives');
  const said = flashArchive; flashArchive = null;
  const row = (a) => h('tr', {},
    h('td', {}, h('b', {}, a.title || a.name), a.title ? h('div', { class: 'small muted' }, a.name) : null, h('div', { class: 'small muted path' }, a.workdir)),
    h('td', { class: 'small' }, new Date(a.archivedAt).toLocaleString('ja-JP')), h('td', { class: 'num' }, String(a.runs)), h('td', { class: 'num' }, mb(a.bytes)),
    h('td', {}, twoPress('元に戻す', '一覧に戻す', async () => { const r = await api('POST', '/api/archive-restore', { id: a.id }); location.hash = `#/p/${enc(r.project)}`; }, ''),
      twoPress('ごみ箱へ', 'このアーカイブをごみ箱へ移す', async () => { const r = await api('POST', '/api/archive-delete', { id: a.id }); flashArchive = `ごみ箱へ移しました: ${r.trash}`; render(); }, 'quiet')));
  show(crumbs(['アーカイブ']), h('h1', {}, 'アーカイブ'), said ? h('p', { class: 'ok path', role: 'status' }, said) : null,
    h('div', { class: 'card' }, h('p', { class: 'small muted' }, 'プロジェクトの画面の「設定と取り込み」のいちばん下にある「プロジェクトを片付ける」で、ここに移せます。本体のフォルダは動きません。'),
      archives.length ? h('table', {}, h('tr', {}, h('th', {}, 'プロジェクト'), h('th', {}, 'アーカイブした日時'), h('th', { class: 'num' }, '実行'), h('th', { class: 'num' }, '大きさ'), h('th', {}, '')), archives.map(row)) : h('p', { class: 'muted' }, 'アーカイブしたプロジェクトはありません。')));
  return 0;
}
