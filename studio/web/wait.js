/* While a page is being fetched or a press is being carried out: the page takes no input, and after a moment says what it waits for. */

const PLACE = { '': 'ホーム', new: '新しいプロジェクト', vms: 'VM', archive: 'アーカイブ', ai: 'AI とモデル', instructions: '毎回の指示', usage: '残り', rules: 'ルール', skills: 'スキル' };
const SHOW_AFTER_MS = 200;
const LONG_MS = 8000;
const wait = { page: null, presses: 0, since: 0, timer: 0, focus: null };

/** The words for what is waited for. A page can be left while it loads; a press is carried out to its end. */
function waitWords() {
  const s = Math.floor((Date.now() - wait.since) / 1000);
  const what = wait.presses ? '処理しています' : `${wait.page}を読み込んでいます`;
  return `${what}…${s >= 3 ? `（${s}秒）` : ''}${!wait.presses && s * 1000 >= LONG_MS ? ' 左の一覧から、ほかの画面へ移れます。' : ''}`;
}
function waitChanged() {
  const main = document.getElementById('view'); const box = document.getElementById('wait');
  const on = wait.page !== null || wait.presses > 0;
  if (on && !main.inert) {
    wait.focus = main.contains(document.activeElement) ? document.activeElement : null;
    wait.since = Date.now();
    main.inert = true; main.setAttribute('aria-busy', 'true');
    const say = () => { box.hidden = false; main.classList.add('waiting'); box.lastElementChild.textContent = waitWords(); wait.timer = setTimeout(say, 1000); };
    wait.timer = setTimeout(say, SHOW_AFTER_MS);
  } else if (!on && main.inert) {
    clearTimeout(wait.timer);
    box.hidden = true; main.inert = false; main.classList.remove('waiting'); main.removeAttribute('aria-busy');
    if (wait.focus?.isConnected && document.activeElement === document.body) wait.focus.focus({ preventScroll: true });
    wait.focus = null;
  }
}
/** The page at `parts` (the address, split) is being fetched; null = it is there. */
function waitForPage(parts) {
  wait.page = parts === null ? null : ['p', 'r'].includes(parts[0]) && parts[1] ? `「${parts[0] === 'r' && parts[2] || nameShown(parts[1])}」` : PLACE[parts[0]] ? `「${PLACE[parts[0]]}」` : '画面';
  waitChanged();
}
/** Holds the page while a press is carried out. */
async function whilePressed(work) {
  wait.presses++; waitChanged();
  try { return await work(); } finally { wait.presses--; waitChanged(); }
}
