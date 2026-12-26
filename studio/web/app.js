// AttractorStudio GUI. Plain DOM, no innerHTML: every text from the server is inserted as text.
'use strict';
const TOKEN = document.querySelector('meta[name="studio-token"]').content;
const view = document.getElementById('view');
let timer = null;
/** A one-time note for the next project page (e.g. a project was made but its draft could not start). */
let flash = null;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/** Folded sections the person opened, by key, so the page's automatic refresh does not close them. */
const openKeys = new Set();
const closedKeys = new Set();
/** Unsaved input of forms that the server fills (settings, drafts, answers), by data-keep, so a refresh does not lose it. */
const kept = new Map();
const keptUnder = (prefix) => [...kept.keys()].some((k) => k.startsWith(prefix));
const dropKept = (prefix) => { for (const k of [...kept.keys()]) if (k.startsWith(prefix)) kept.delete(k); };
const keep = (e) => {
  const el = e.target;
  if (!el.dataset || !el.dataset.keep) return;
  if (el.type === 'radio') for (const o of view.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`)) kept.set(o.dataset.keep, o.checked);
  else kept.set(el.dataset.keep, el.type === 'checkbox' ? el.checked : el.value);
  for (const n of view.querySelectorAll('[data-unsaved]')) n.hidden = !keptUnder(n.dataset.unsaved);
};
view.addEventListener('input', keep);
view.addEventListener('change', keep);
let shownHash = null;
const show = (...nodes) => {
  const same = shownHash === location.hash; const y = window.scrollY;
  const scrolled = new Map([...view.querySelectorAll('[data-scroll]')].map((el) => [el.dataset.scroll, el.scrollTop])); // lists that scroll by themselves
  view.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined));
  for (const d of view.querySelectorAll('details[data-key]')) {
    const key = d.dataset.key;
    if (openKeys.has(key)) d.open = true; else if (closedKeys.has(key)) d.open = false;
    d.addEventListener('toggle', () => { (d.open ? openKeys : closedKeys).add(key); (d.open ? closedKeys : openKeys).delete(key); });
  }
  for (const el of view.querySelectorAll('[data-keep]')) {
    if (!kept.has(el.dataset.keep)) continue;
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = kept.get(el.dataset.keep); else el.value = kept.get(el.dataset.keep);
    if (el.refresh) el.refresh();
  }
  for (const n of view.querySelectorAll('[data-unsaved]')) n.hidden = !keptUnder(n.dataset.unsaved);
  for (const el of view.querySelectorAll('[data-scroll]')) el.scrollTop = scrolled.get(el.dataset.scroll) ?? 0;
  if (same) window.scrollTo(0, y); // a refresh of the same page keeps its place
  shownHash = location.hash;
};
/** Lines of the activity list the person opened, and what was fetched for them. */
const openSteps = new Set();
const stepCache = new Map();
/** What ended roles did, fetched once: it does not change any more. */
const roleCache = new Map();
/** Which stop of a run's row of roles is open, by run: a role's log, "council-<round>", or null when the person closed it. Unset: the role at work. */
const openStop = new Map();

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json', 'x-studio-token': TOKEN } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

/** Where this page is, from the home page down: [words, address, what it looks like]. The last one is the page itself. */
const crumbs = (...way) => h('nav', { class: 'crumbs', 'aria-label': 'いまの場所' }, h('a', { href: '#/' }, 'ホーム'),
  way.map(([label, href, looks]) => [icon('chevron'), looks ? tile(looks) : null, href ? h('a', { href }, label) : h('span', { 'aria-current': 'page' }, label)]));

/** A button that opens the Mac's own panel and hands over the chosen path. The page may have been redrawn meanwhile: a field is found again by its data-keep. */
function chooseButton(el, { kind = 'folder', message, start, put }) {
  const label = kind === 'folder' ? 'フォルダを選ぶ' : kind === 'file' ? 'ファイルを選ぶ' : '選んで足す';
  const said = h('span', { class: 'small err', role: 'status' });
  const b = h('button', { type: 'button', onclick: async () => {
    b.disabled = true; said.textContent = '';
    try {
      const r = await api('POST', '/api/choose', { kind, message, start: start || el.value.trim() });
      const now = el.isConnected || !el.dataset.keep ? el : view.querySelector(`[data-keep="${CSS.escape(el.dataset.keep)}"]`) || el;
      if (r.path) { now.value = put ? put(r, now.value) : r.path; now.dispatchEvent(new Event('input', { bubbles: true })); }
    } catch (e) { said.textContent = e.message; }
    b.disabled = false;
  } }, icon('folder'), label);
  return h('span', { class: 'row choose' }, b, said);
}
/** The chosen path as another line of a list. */
const addLine = (r, value) => [...value.split('\n').filter((x) => x.trim() && x.trim() !== r.path), r.path].join('\n');
/** The chosen path as seen from the work folder. */
const inside = (workdir, r) => { if (!r.path.startsWith(workdir + '/')) throw new Error('作業フォルダの中から選んでください'); return r.path.slice(workdir.length + 1) + (r.folder ? '/' : ''); };
/** A file whose text is read into the page: our own button in front of the browser's. */
function readButton(accept, read) {
  const input = h('input', { type: 'file', accept, hidden: true });
  input.addEventListener('change', async () => { const file = input.files[0]; if (file) read(await file.text()); input.value = ''; });
  return h('span', {}, input, h('button', { type: 'button', class: 'quiet', onclick: () => input.click() }, icon('folder'), 'ファイルから読み込む'));
}

const usd = (n) => (n === null || n === undefined ? '-' : '$' + Number(n).toFixed(2));
const mins = (ms) => (!ms ? '-' : ms < 60_000 ? '1分未満' : ms < 5_400_000 ? `${Math.round(ms / 60_000)}分` : `${Math.floor(ms / 3_600_000)}時間${Math.round((ms % 3_600_000) / 60_000)}分`);
const ago = (t) => {
  if (!t) return '-';
  const s = (Date.now() - t) / 1000;
  return s < 90 ? `${Math.round(s)}秒前` : s < 5400 ? `${Math.round(s / 60)}分前` : s < 172800 ? `${Math.round(s / 3600)}時間前` : new Date(t).toLocaleString('ja-JP');
};
/** The word for what a run is doing (src/situation.ts): the same one in the sidebar, the lists and on its page. */
const stateWord = (x) => h('span', { class: `state t-${x.tone}` }, h('i', { class: 'state-dot' }), x.word);
/** How one group's run of a fix chain ended; the chain keeps only the bare status. */
const statusWord = (status) => stateWord(status === 'done' ? { tone: 'ok', word: '完了' } : status === 'running' ? { tone: 'work', word: '実行中' } : status === 'waiting' ? { tone: 'you', word: '答え待ち' } : status === 'new' ? { tone: 'idle', word: '未開始' } : { tone: 'stop', word: '停止' });
const ROLE = { dispatch: '振り分け役', build: '作る役', plan: '設計', code: 'コーディング', fix: '指摘の修正', council: '評議会', dissent: '反証役', chair: '議長', audit: '監査', 'lens-code-review': 'コードレビュー', 'lens-spec-review': '仕様レビュー', research: '外部調査', inspect: '点検', verify: '指摘の確認', learn: '学び',
  'review-code': 'レビュー: コード全般', 'review-errors': 'レビュー: エラー処理', 'review-tests': 'レビュー: テスト', 'review-types': 'レビュー: 型の設計', 'review-comments': 'レビュー: コメント' };
const roleName = (r) => ROLE[r] || r;
/** One place in a group of roles that work side by side: "委員 A の最初の答え", "指摘の確認 2". */
function seatName(a) {
  const m = /^council\/m(\d+)-(first|final)$/.exec(a.seat || '');
  if (m) return `委員 ${String.fromCharCode(64 + Number(m[1]))} の${m[2] === 'first' ? '最初の答え' : '答え直し'}`;
  const v = /^verify-(\d+)$/.exec(a.seat || '');
  return v ? `${roleName('verify')} ${v[1]}` : roleName(a.role);
}
const teamName = (list) => `${list[0].role.startsWith('review-') ? 'レビュー' : roleName(list[0].role)} ${list.length}役`;
const isInspect = (s) => ['inspect', 'review', 'diagnose'].includes(s && s.config && s.config.playbook);
/** How a role's process ended, for the table of roles. */
const END = { completed: '終了', end_turn: '終了', success: '終了', timeout: '時間切れ', 'no-result': '途中で切れた', budget_exceeded: '費用の上限', budget_exhausted: '費用の上限', error_max_budget_usd: '費用の上限', error_max_turns: '手数の上限', max_turns: '手数の上限' };

/** Money against its cap; on a subscription it is only a yardstick. */
function costBar(cost, cap, plan = false) {
  const bar = h('span', { class: 'bar' }, h('span'));
  bar.firstChild.style.width = cap ? Math.min(100, (100 * cost) / cap) + '%' : '0';
  return h('span', { class: 'cost', title: plan ? 'API ならいくらかの目安です。サブスクなので請求はありません' : '' }, `${usd(cost)} / ${usd(cap)}`, bar);
}
/** How many of the criteria pass, one mark each; earlier rounds in words. */
function passes(history, total) {
  if (!history.length) return h('span', { class: 'muted' }, 'まだ採点前');
  const n = history[history.length - 1];
  return h('span', { class: 'passes', title: '監査で合格した項目の数' }, total && total <= 24 ? h('span', { class: 'pass-marks', 'aria-hidden': 'true' }, Array.from({ length: total }, (_, i) => h('i', { class: i < n ? 'on' : null }))) : null,
    `${n}${total ? ` / ${total}` : ''}`, history.length > 1 ? h('span', { class: 'muted' }, `（${history.join(' → ')}）`) : null);
}

// A small Markdown subset (headings, lists, paragraphs, **bold**, `code`), built as DOM.
function inline(text) {
  const out = []; const re = /(\*\*[^*]+\*\*|`[^`]+`)/g; let i = 0; let m;
  while ((m = re.exec(text))) { if (m.index > i) out.push(text.slice(i, m.index)); out.push(m[0][0] === '`' ? h('code', {}, m[0].slice(1, -1)) : h('strong', {}, m[0].slice(2, -2))); i = re.lastIndex; }
  if (i < text.length) out.push(text.slice(i));
  return out;
}
function markdown(src) {
  const root = h('div', { class: 'md' }); let list = null; let fence = null;
  for (const line of src.split('\n')) {
    if (line.startsWith('```')) { if (fence) { root.append(h('pre', {}, fence.join('\n'))); fence = null; } else { fence = []; list = null; } continue; }
    if (fence) { fence.push(line); continue; }
    const hm = /^(#{1,3}) (.*)/.exec(line);
    const lm = /^\s*[-*] (.*)/.exec(line);
    if (hm) { list = null; root.append(h('h' + (hm[1].length + 1), {}, inline(hm[2]))); }
    else if (lm) { if (!list) { list = h('ul'); root.append(list); } list.append(h('li', {}, inline(lm[1]))); }
    else if (line.trim()) { list = null; root.append(h('p', {}, inline(line))); }
    else list = null;
  }
  if (fence) root.append(h('pre', {}, fence.join('\n')));
  return root;
}

// ---- views -------------------------------------------------------------------------------------------------------

const KIND = { say: 'say', read: 'look', write: 'edit', run: 'cmd', vm: 'screen', search: 'look', agent: 'helper', other: 'dot', error: 'trouble', done: 'check' };
/** The plain-language kinds of work (see summarizeActivity in src/activity.ts): icon and word. */
const GROUP = {
  look: ['look', '調べる'], edit: ['edit', '書く'], test: ['test', 'テスト'], cmd: ['cmd', 'コマンド'], screen: ['screen', '画面確認'], web: ['web', 'ウェブ'],
  helper: ['helper', '手伝い'], trouble: ['trouble', 'つまずき'], plan: ['plan', '整理'], think: ['think', '考え中'], done: ['check', '終了'], skill: ['skill', 'スキル'],
};
const g = (k) => GROUP[k] || ['dot', k];

/** What one role did or is doing: under its stop in the row of roles (`under`), or as a section of its own. */
function activityCard(name, id, act, seat, several, skills, under = false) {
  if (!act.log) return null; // the head says what is going on
  const now = Date.now();
  const sm = act.summary || { steps: [], todos: [], mix: {}, files: [] };
  const quiet = act.lastAt ? (now - act.lastAt) / 1000 : 0;
  const live = act.running;
  // 1. Who, and for how long.
  // While it runs, the head of the page already says who, on which model and for how long.
  const model = seat.model;
  const head = h('div', { class: 'row spread' },
    live ? several || under ? h('div', { class: 'row' }, h('span', { class: `role-chip live r-${seat.role}` }, seatName(seat)), modelChip(model)) : null : h('div', { class: 'row' }, h('span', { class: `role-chip r-${seat.role}` }, seatName(seat)), modelChip(model), h('span', { class: 'small muted' }, `終わった役（${ago(act.lastAt)}）`)),
    sm.errors ? h('span', { class: 'small' + (sm.errors - sm.refused ? ' warn' : ' muted'), title: '閉じ込めで止められた操作は、作業フォルダの外に出ようとしたもので、想定どおりです' },
      `つまずき ${sm.errors - sm.refused} ・ 止められた操作 ${sm.refused}`) : null);
  // 2. What it is doing now, in one line, and what it last said.
  // The role's own words for what it is doing and why come first; the line built from its tool calls goes under them.
  // An ended role's last words say more than its last tool call.
  const nowLine = (live || !sm.said) && (sm.now || sm.intent) ? h('div', { class: 'now g-' + (sm.now ? sm.now.group : 'think') + (live ? ' live' : '') }, icon(g(sm.now ? sm.now.group : 'think')[0]),
    h('div', {}, h('div', {}, (live ? '' : '最後: ') + (sm.intent || sm.now.text)), sm.intent && sm.now ? h('div', { class: 'small muted plain' }, sm.now.text) : null)) : null;
  const said = sm.said ? h('div', { class: 'said' }, sm.said) : null;
  const mins = `${Math.floor(quiet / 60)} 分`;
  const slow = !live || quiet < 60 ? null : sm.waiting ? h('p', { class: 'small' }, `次の操作が終わるのを ${mins}待っています: `, h('code', { class: 'path' }, sm.waiting))
    : h('p', { class: 'small muted' }, `${mins}ほど新しい動きがありません。役が考えている間は、表示が増えません。`);
  // 3. Its own to-do list.
  const todos = sm.todos.length ? h('div', {}, h('h3', {}, `この役のやること（${sm.todos.filter((t) => t.state === 'done').length}/${sm.todos.length}）`),
    h('ul', { class: 'todos' }, sm.todos.map((t) => h('li', { class: 't-' + t.state }, t.state === 'done' ? icon('check') : h('i', { class: 'todo-mark' }), t.text)))) : null;
  // 4. The flow of its work: consecutive steps of one kind folded into a block.
  // A skill the role used, but whose step is no longer in the short row, stands in front.
  const shown = sm.steps.filter((st) => st.group === 'skill').flatMap((st) => st.targets);
  const earlier = (skills ? skills.skills : []).filter((s) => skillUsed(s) && !shown.includes(s.name)).map((s) => s.name);
  const steps = [...(earlier.length ? [{ group: 'skill', count: 1, targets: earlier, first: '' }] : []), ...sm.steps];
  const flow = steps.length ? h('div', {}, h('h3', {}, '作業の流れ（古い → 新しい）'),
    h('div', { class: 'flow' }, steps.map((st, i) => h('div', { class: 'step g-' + st.group + (st.failed ? ' failed' : '') + (st.refusedOnly ? ' refused' : '') + (live && i === steps.length - 1 ? ' current' : ''), title: st.first },
      h('div', {}, icon(st.refusedOnly ? 'refused' : g(st.group)[0]), h('b', {}, st.refusedOnly ? '外への操作を拒否' : g(st.group)[1]), st.count > 1 ? h('span', { class: 'n' }, `×${st.count}`) : null),
      st.targets.length ? h('div', { class: 'targets' }, st.targets.join('、')) : null)))) : null;
  const files = sm.files.length ? h('div', {}, h('h3', {}, '書いたファイル'), h('div', { class: 'chips' }, sm.files.map((f) => h('span', { class: 'chip', title: f.file }, f.file.split('/').pop(), f.times > 1 ? h('span', { class: 'n' }, ` ×${f.times}`) : null)))) : null;
  // 5. Everything, for when the person wants the detail.
  // A click on a line shows the whole step: the full message, or the tool's whole input and output (fetched once).
  const stepLine = (it) => {
    const key = `${id}|${act.log}|${it.ref || ''}|${it.kind}|${it.text.slice(0, 40)}`;
    const more = h('div', { class: 'more' });
    const fill = () => {
      if (it.full) { more.replaceChildren(h('pre', {}, it.full)); return; }
      const got = stepCache.get(key);
      if (got) { more.replaceChildren(...(got.error ? [h('p', { class: 'err' }, got.error)] : [h('div', { class: 'small muted' }, got.tool), h('pre', {}, got.input), got.output ? h('div', { class: 'small muted' }, '結果') : null, got.output ? h('pre', {}, got.output) : null].filter(Boolean))); return; }
      more.replaceChildren(h('span', { class: 'small muted' }, '読み込んでいます…'));
      api('GET', `/api/activity-detail?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&log=${encodeURIComponent(act.log)}&ref=${encodeURIComponent(it.ref)}`)
        .then((d) => { stepCache.set(key, d); fill(); }).catch((e) => { stepCache.set(key, { error: e.message }); fill(); });
    };
    const can = !!(it.full || it.ref);
    const li = h('li', { class: 'k-' + it.kind + (it.sub ? ' sub' : '') + (can ? ' can-open' : ''), title: can ? 'クリックで全文' : '' },
      h('div', { class: 'line' }, icon(KIND[it.kind] || 'dot'), h('span', {}, it.text)), more);
    if (can) {
      if (openSteps.has(key)) fill(); else more.hidden = true;
      li.firstChild.addEventListener('click', () => {
        if (openSteps.has(key)) { openSteps.delete(key); more.hidden = true; } else { openSteps.add(key); more.hidden = false; fill(); }
      });
    }
    return li;
  };
  const list = h('ul', { class: 'activity' }, act.items.slice().reverse().map(stepLine));
  const details = h('details', { class: 'raw', 'data-key': several ? `raw|${id}|${act.log}` : `raw|${id}` }, h('summary', {}, `細かい記録（新しい順、${act.items.length}件。行をクリックで全文）`), list);
  const shotUrl = act.shot ? `/api/shot?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&t=${Math.round(act.shot.at)}` : null;
  const shot = shotUrl ? h('div', {}, h('h3', {}, 'アプリの最新の画面'), h('a', { href: shotUrl, target: '_blank', rel: 'noopener' }, h('img', { class: 'shot', alt: 'アプリの最新の画面', src: shotUrl })), h('p', { class: 'small muted' }, `${ago(act.shot.at)}（${act.shot.name}）`)) : null;
  const main = h('div', {}, nowLine, said, slow, flow, skills ? skillLine(skills) : null, files);
  return h('div', { class: under ? 'stop-work' : 'card' }, under ? null : h('h2', {}, live ? 'いまの作業' : '最後に動いた役'), head,
    todos || shot ? h('div', { class: 'two' }, main, h('div', {}, todos, shot)) : main, details);
}

/** One stop on the line of roles. With `open` ({ on, press }) it is a button that shows the role's work under its row. */
const stopOf = (cls, open, ...content) => {
  const mark = h('i', { class: 'stop', 'aria-hidden': 'true' }, /^(done|judge j-done)\b/.test(cls) ? icon('check') : /^failed\b/.test(cls) ? icon('cross') : null);
  return open ? h('button', { class: 'pipe ' + cls, 'aria-expanded': String(open.on), title: open.on ? 'もう一度押すと閉じます' : '押すと、この役の作業を下に出します', onclick: open.press }, mark, content) : h('div', { class: 'pipe ' + cls }, mark, content);
};

const STEP = { done: '済', now: '動作中', todo: 'これから', failed: '途中で止まった' };
/** One council: why it met, where it is, and one column per member (first answer, answer after reading the others) plus the chair. */
function councilCard(c) {
  const TRIG = { flat: '横ばい', persistent: '居座る指摘', regression: '後退', lead: '設計役の申し出' };
  const phase = (xs) => (xs.every((x) => x.state === 'done') ? 'done' : xs.some((x) => x.state === 'now') ? 'now' : xs.some((x) => x.state === 'failed') ? 'failed' : xs.some((x) => x.state === 'done') ? 'now' : 'todo');
  const phases = [['それぞれが答える', phase(c.members.map((m) => m.first))], ['他の答えを読んで答え直す', phase(c.members.map((m) => m.final))], ...(c.dissent ? [['反証役が崩しにいく', phase([c.dissent.answer])]] : []), ['議長がまとめる', phase([c.chair.answer])],
    ['決定を設計役へ渡す', c.live ? 'todo' : 'done']];
  const strip = h('div', { class: 'pipes' }, phases.map(([label, st]) => stopOf(st === 'done' ? 'done' : st === 'now' && c.live ? 'current' : st === 'failed' ? 'failed' : 'todo', null, h('b', {}, label), h('span', { class: 'small muted' }, STEP[st]))));
  const ans = (title, a, extra) => h('div', { class: 'ans a-' + a.state }, h('div', { class: 'small muted' }, `${title}・${STEP[a.state]}`), a.gist ? h('div', {}, a.gist) : null, extra);
  const changed = (a) => a.changed === null || a.changed === undefined ? null : h('div', { class: 'small ' + (a.changed ? 'warn' : 'muted') }, a.changed ? '考えを変えた' : '考えは変えていない', a.why ? `：${a.why}` : '');
  const cols = h('div', { class: 'council-cols' },
    c.members.map((m, i) => h('div', { class: 'member' + ([m.first, m.final].some((x) => x.state === 'now') ? ' speaking' : '') }, h('b', {}, `委員 ${String.fromCharCode(65 + i)}`), ' ', modelChip(m.model),
      ans('最初の答え', m.first), ans('答え直し', m.final, changed(m.final)))),
    c.dissent ? h('div', { class: 'member dissent' + (c.dissent.answer.state === 'now' ? ' speaking' : '') }, h('b', {}, '反証役'), ' ', modelChip(c.dissent.model), ans('まとまりかけた案の弱点', c.dissent.answer)) : null,
    h('div', { class: 'member chair' + (c.chair.answer.state === 'now' ? ' speaking' : '') }, h('b', {}, '議長'), ' ', modelChip(c.chair.model), ans('決定', c.chair.answer)));
  return h('div', { class: 'card' + (c.live ? ' ask' : '') }, h('div', { class: 'row spread' }, h('h2', {}, `評議会（${c.round}巡の前）`), c.live ? h('span', { class: 'role-chip live' }, '開催中') : h('span', { class: 'small muted' }, usd(c.costUsd))),
    h('p', {}, '開かれた理由: ', c.triggers.map((t) => TRIG[t.kind] || t.kind).join('、')), h('p', { class: 'small muted' }, c.triggers.map((t) => t.detail).join(' / ')),
    strip, cols);
}

const JUDGE = { done: '完了', progress: '前進', flat: '横ばい', regression: '後退', stalled: '行き詰まり', limit: '上限' };
const blockNote = (r) => (r.discarded ? '捨ててやり直し' : r.escapes ? '安全のため停止' : r.endReason === 'timeout' ? '時間切れ' : /budget/.test(r.endReason) ? '費用切れで途中まで' : '');
/** The log a finished role left, named like its record. */
const logOf = (r) => (r.recordPath || '').split('/').pop().replace(/\.record\.json$/, '');
const doneBlock = (r, open) => stopOf(r.discarded ? `todo r-${r.role}` : r.escapes || r.failed || r.endReason === 'timeout' || r.endReason === 'no-result' || /budget/.test(r.endReason) ? `failed r-${r.role}` : `done r-${r.role}`, open(logOf(r)), h('b', {}, seatName(r)), h('span', { class: 'small' }, modelName(r.model)), h('span', { class: 'small muted' }, `${mins(r.durationMs)} ・ ${usd(r.costUsd)}`), blockNote(r) ? h('span', { class: 'small err' }, blockNote(r)) : null);
/** The run as a row of role blocks per round: done ones with time and cost, the one running now, and the ones still to come. `sel`: { key, press(key), panel, drawn } — the open stop, what stands under its row, and the set that gets every stop drawn. */
function pipeline(s, active, running, models, efforts, sel) {
  if (!s) return null;
  const c = s.config || {};
  const activeRole = active.length ? active[0].role : null; // side by side they are all of one step
  const COUNCIL = ['council', 'dissent', 'chair'];
  const open = (key) => (key ? { on: sel.key === key, press: () => sel.press(key) } : null);
  /** One round: its stops, and under them the work of the one that is open. */
  const row = (label, blocks, keys) => keys.forEach((k) => sel.drawn.add(k)) ?? h('div', { class: 'pipe-row' }, h('span', { class: 'round small muted' }, label), h('div', { class: 'grow' }, h('div', { class: 'pipes' }, blocks), sel.panel && keys.includes(sel.key) ? sel.panel : null));
  const live = active.map((a) => a.log);
  const todo = (r) => stopOf(`todo r-${r}`, null, h('b', {}, roleName(r)), h('span', { class: 'small' }, modelName(models[r]), effortNote(efforts[r])), h('span', { class: 'small muted' }, r === 'fix' ? '指摘があれば' : 'これから'));
  const one = (a) => stopOf(`current r-${a.role}`, open(a.log), h('b', {}, seatName(a)), h('span', { class: 'small' }, modelName(a.model), a.model ? effortNote(efforts[a.role]) : null), h('span', { class: 'small muted' }, `${a.checking ? '確認中' : '動作中'} ${mins(Date.now() - a.startedAt)}`));
  const current = () => active.map(one); // more than one: they work side by side
  const plan = isInspect(s) ? [...(c.reviewers ? c.reviewers.map((r) => 'review-' + r) : ['inspect']), 'verify'] : c.singleBuilder || !c.coder ? ['build', ...(c.lenses && c.lenses.codeReview ? ['lens-code-review', 'fix'] : []), 'audit'] : ['plan', 'code', 'lens-code-review', 'fix', 'audit'];
  const rows = [];
  const rounds = new Map();
  const after = (s.lensRuns || []).filter((r) => r.role === 'learn'); // the learning step runs last, though it is not part of a round
  for (const r of s.lensRuns || []) { if (r.role === 'learn') continue; if (!rounds.has(0)) rounds.set(0, []); rounds.get(0).push(r); }
  for (const a of s.attempts || []) { if (!rounds.has(a.round)) rounds.set(a.round, []); rounds.get(a.round).push(...a.runs.map((r) => ({ ...r, judged: a.judgement }))); }
  const last = Math.max(0, ...[...rounds.keys()]);
  for (const [round, runs] of [...rounds].sort((x, y) => x[0] - y[0])) {
    // A council is one block however many member runs it took.
    const isCouncil = (r) => COUNCIL.includes(r.role);
    const council = (s.councils || []).filter((cc) => cc.round === round).map((cc) => stopOf('done r-council', open(`council-${round}`), h('b', {}, '評議会'), h('span', { class: 'small muted' }, `委員 ${cc.members.length}人・${usd(cc.costUsd)}`)));
    if (s.councilNow && s.councilNow.round === round) council.push(stopOf('current r-council', open(`council-${round}`), h('b', {}, '評議会'), h('span', { class: 'small' }, `開催中・委員 ${s.councilNow.members.length}人`)));
    const blocks = council.concat(runs.filter((r) => !isCouncil(r)).map((r) => doneBlock(r, open)));
    const keys = [`council-${round}`, ...runs.map(logOf)];
    const att = (s.attempts || []).filter((a) => a.round === round).pop();
    if (round === last && running && activeRole && round > 0) {
      if (!COUNCIL.includes(activeRole)) { blocks.push(...current()); keys.push(...live); }
      const seen = new Set(runs.map((r) => r.role).concat(active.map((a) => a.role)));
      const at = COUNCIL.includes(activeRole) ? -1 : Math.max(...active.map((a) => plan.indexOf(a.role)));
      for (const p of plan.slice(at + 1)) if (!seen.has(p)) blocks.push(todo(p));
    }
    if (att && att.judgement) blocks.push(stopOf('judge j-' + att.judgement.state, null, h('b', {}, '判定'), h('span', { class: 'small' }, `${JUDGE[att.judgement.state] || att.judgement.state}・合格 ${att.judgement.passCount}`)));
    rows.push(row(round === 0 ? '開始前' : `${round}巡`, blocks, keys));
  }
  // A round that has started but has no finished role yet.
  if (running && activeRole && activeRole !== 'learn' && !rounds.has(last + 1) && (s.attempts || []).every((a) => a.judgement)) {
    const blocks = [...current(), ...plan.slice(plan.indexOf(activeRole) + 1).map(todo)];
    rows.push(row(`${last + 1}巡`, blocks, live));
  }
  if (after.length || (running && activeRole === 'learn')) rows.push(row('終わり', [...after.map((r) => doneBlock(r, open)), ...(running && activeRole === 'learn' ? current() : [])], [...after.map(logOf), ...live]));
  return rows.length ? h('div', { class: 'card' }, h('h2', {}, '進み具合'), rows) : null;
}

/** The lead's questions as cards: pick an option (the lead's choice is preselected and marked) or write your own. */
function questionsCard(name, id, qs, inspect) {
  const msg = h('span', { class: 'small' });
  const picks = qs.map((q) => {
    const group = `q-${id}-${q.id}`;
    const radios = q.options.map((o, i) => h('label', { class: 'option' + (o.chosen ? ' recommended' : '') },
      h('input', { type: 'radio', name: group, 'data-keep': `${group}|${i}`, value: String(i), ...(o.chosen ? { checked: true } : {}) }),
      h('span', {}, h('b', {}, o.label), o.chosen ? h('span', { class: 'tag reco' }, 'おすすめ') : null, o.note ? h('div', { class: 'small muted' }, o.note) : null)));
    const own = h('textarea', { class: 'short', 'data-keep': `${group}|own`, 'aria-label': `${q.id} の答え`, placeholder: q.options.length ? '任意。選択肢にない答えや補足' : '答えを書いてください（空なら役の読み方で進みます）' });
    const card = h('div', { class: 'question' }, h('h3', {}, `${q.id}. ${q.text}`), q.detail ? h('p', { class: 'small muted' }, q.detail) : null, ...radios, own);
    return { q, card, own, group };
  });
  const send = async (mine) => {
    msg.textContent = '送っています…'; msg.className = 'small';
    const answers = !mine ? [] : picks.map(({ q, own, group }) => {
      const r = document.querySelector(`input[name="${CSS.escape(group)}"]:checked`);
      return { id: q.id, ...(r ? { choice: Number(r.value) } : {}), ...(own.value.trim() ? { text: own.value.trim() } : {}) };
    });
    try { await api('POST', '/api/answer', { project: name, id, answers }); dropKept(`q-${id}-`); msg.textContent = '答えを渡しました'; render(); }
    catch (e) { msg.textContent = e.message; msg.className = 'err'; render(); }
  };
  return h('div', { class: 'card ask' }, h('h2', {}, inspect ? '直す指摘を選んでください（答えると点検を終えます）' : '質問'),
    h('p', { class: 'small muted' }, inspect ? '確認役が再現できた指摘だけを出しています。「直す」を選んだものが、次の小さな修正の依頼（loop/fix-request.md）になります。'
      : '選んだ答えは、このあとの作業すべてに伝わります。'),
    inspect ? null : h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => send(false) }, '全部おまかせで再開'), h('span', { class: 'small muted' }, 'どの質問も、おすすめのまま進めます。')),
    ...picks.map((p) => p.card), h('div', { class: 'row' }, h('button', { class: inspect ? 'primary' : '', onclick: () => send(true) }, inspect ? '選んで点検を終える' : '選んだ答えで再開'), msg));
}

/** One group of findings, as its titles. */
const groupTitles = (ids, ins) => ids.map((x) => { const f = ins?.findings.find((y) => y.id === x); return f ? `${x} ${f.title}` : x; });

/** After a finished inspection: fix the findings the person chose, in groups (two presses, with one cap for all). */
function fixCard(name, id, s, d, ins, pay) {
  const groups = d.fixes.groups;
  const legacy = `${id}-fix`;
  if (d.runIds.includes(legacy)) return h('div', { class: 'card' }, h('h2', {}, '選んだ指摘の修正'), h('p', {}, '修正の実行があります: ', h('a', { href: `#/r/${enc(name)}/${enc(legacy)}` }, legacy)));
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(Math.min(100, Math.max(s.config.limits.maxCostUsd, groups.length * 6))) });
  const go = twoPress('修正を始める', () => payAsk(pay, cap.value, '修正する'), async () => { await api('POST', '/api/fix', { project: name, id, maxCostUsd: Number(cap.value) }); await render(); scrollTo(0, 0); }); // how far it is stands at the top
  const many = groups.length > 1;
  return h('div', { class: 'card' }, h('h2', {}, '選んだ指摘を直す'),
    h('p', { class: 'small' }, many ? `「直す」を選んだ ${groups.flat().length} 件を ${groups.length} 組に分け、重いものから1組ずつ順に、最後まで自動で直します。同じファイルの指摘は、できるだけ同じ組にしています。` : `「直す」を選んだ ${groups.flat().length} 件を直します。`),
    many ? h('ol', { class: 'small' }, groups.map((g) => h('li', {}, groupTitles(g, ins).join(' ／ ')))) : null,
    h('p', { class: 'small muted' }, `${many ? '組ごとに、' : ''}指摘を再現してから最小の変更で直し、直す前は落ちて直したあとは通るテストを足します。別の役がレビューし、監査役が、再現しなくなったか、前に通っていたテストが通るか、ほかが変わっていないかを確かめます。変更が広がったときは新規構築の進め方へ自動で移ります。${many ? '直しきれない指摘があっても、直った分を残して次の組へ進みます。' : ''}作業フォルダが点検した版のままでないと始められません。` + payNote(pay)),
    d.project.inPlace ? h('p', { class: 'small' }, d.project.options.ownBranch ? `専用のブランチを1本作って、${many ? '全部の組を' : ''}そこで直します。` : '今のブランチに直接コミットします。専用のブランチで直したいときは、プロジェクトの「実行する」の「作業フォルダの git」で選べます。') : null,
    h('div', { class: 'row' }, h('span', {}, many ? '全部の組の合計の上限 $' : '上限 $'), cap, go));
}

/** The fixes of a finished inspection once they have been started: how far each group is, and how to go on. */
function fixProgressCard(name, id, d, ins) {
  const c = d.fixes.chain;
  const msg = h('span', { class: 'small', role: 'status' });
  const stop = async (e) => { e.target.disabled = true; try { await api('POST', '/api/fix-stop', { project: name, id }); msg.textContent = '停止を伝えました。いまの役の結果を保存してから止まります。'; } catch (x) { msg.textContent = x.message; } };
  const done = c.batches.flatMap((b) => b.fixed || []).length;
  const left = c.batches.filter((b) => b.fixed === null).length;
  const cap = h('input', { type: 'number', class: 'narrow', min: '0.5', max: '100', step: '0.5', value: String(Math.min(100, Math.max(6, left * 6))) });
  const go = twoPress('残りを続ける', () => payAsk(d.pay.run, cap.value, '続ける'), async () => { await api('POST', '/api/fix', { project: name, id, maxCostUsd: Number(cap.value) }); render(); });
  const rows = c.batches.map((b, i) => {
    const open = b.fixed ? b.ids.filter((x) => !b.fixed.includes(x)) : [];
    return h('tr', {}, h('td', {}, `${i + 1}`), h('td', { class: 'small' }, groupTitles(b.ids, ins).map((t) => h('div', {}, t))),
      h('td', {}, b.status ? h('a', { href: `#/r/${enc(name)}/${enc(b.runId)}` }, statusWord(b.status)) : h('span', { class: 'small muted' }, 'まだ')),
      h('td', { class: 'small' }, b.fixed === null ? '' : open.length ? `直った ${b.fixed.length} 件、残り ${open.join('、')}` : `${b.fixed.length} 件とも直った`), h('td', { class: 'num' }, b.status ? usd(b.costUsd) : ''));
  });
  return h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, '選んだ指摘の修正'), c.running ? h('button', { class: 'danger', onclick: stop }, '修正を止める') : null),
    h('p', {}, `${c.batches.flatMap((b) => b.ids).length} 件のうち ${done} 件が直りました。${c.finished ? '最後の組まで終わっています。' : c.running ? '1組ずつ順に進めています。' : ''}`),
    c.stopped && !c.finished ? h('p', { class: 'warn' }, c.stopped.text, c.stopped.runId ? [' ', h('a', { href: `#/r/${enc(name)}/${enc(c.stopped.runId)}` }, '開く')] : null) : null,
    costBar(c.costUsd, c.capUsd),
    h('table', {}, h('tr', {}, h('th', {}, '組'), h('th', {}, '指摘'), h('th', {}, '状態'), h('th', {}, '結果'), h('th', { class: 'num' }, '費用')), rows),
    c.finished || c.running || c.stopped?.why === 'waiting' ? null : h('div', { class: 'row' }, h('span', {}, 'ここからの上限 $'), cap, go), msg);
}

/** On the page of one group's run: which group it is, and the way back to all of them. */
const chainNote = (name, c) => (c && c.total > 1 ? h('p', { class: 'small' }, `「${c.review}」で選んだ指摘の修正、${c.total} 組のうち ${c.n} 組目です。`, h('a', { href: `#/r/${enc(name)}/${enc(c.review)}` }, '全体の進み具合')) : null);

/** The inspect playbook's result: each finding with the verifier's verdict, and the score against the answer key if one was given. */
const SEV_JA = { critical: '重大', major: '中', minor: '軽微', unknown: '不明' };
function inspectionCard(ins, title = '点検の結果') {
  const V = { confirmed: ['再現した', 'ok'], 'not-reproduced': ['再現しなかった', 'muted'], 'not-a-problem': ['問題ではない', 'muted'] };
  const sc = ins.score;
  const rows = ins.findings.map((f) => {
    const v = ins.verdicts.find((x) => x.id === f.id);
    const [label, cls] = v ? V[v.verdict] : ['未確認', 'warn'];
    const sv = v && v.severity && v.severity !== 'unknown' ? v.severity : f.severity;
    return h('tr', {}, h('td', {}, h('b', {}, f.id), ' ', f.title, f.plain ? h('div', { class: 'small muted' }, f.plain) : null, f.by ? h('div', { class: 'small muted' }, `見つけた役: ${f.by.map(roleName).join('、')}`) : null), h('td', {}, SEV_JA[sv] || sv), h('td', { class: 'small' }, f.where),
      h('td', { class: 'verdict v-' + (v ? v.verdict : 'none') }, label), h('td', { class: 'small muted' }, v ? v.note : ''));
  });
  return h('div', { class: 'card' }, h('h2', {}, title),
    sc ? h('div', { class: 'row' },
      h('div', { class: 'stat' }, h('b', {}, `${sc.found.length}/${sc.expected}`), h('span', { class: 'small muted' }, '既知の問題を発見')),
      h('div', { class: 'stat' }, h('b', {}, String(sc.confirmed)), h('span', { class: 'small muted' }, '再現した指摘')),
      h('div', { class: 'stat' + (sc.falseAlarms ? ' bad' : '') }, h('b', {}, String(sc.falseAlarms)), h('span', { class: 'small muted' }, '誤った指摘')),
      sc.missed.length ? h('span', { class: 'small muted' }, `見逃し: ${sc.missed.join(', ')}`) : null) : null,
    ins.problems.length ? h('ul', { class: 'small warn' }, ins.problems.map((p) => h('li', {}, p))) : null,
    ins.findings.length ? h('table', {}, h('tr', {}, h('th', {}, '指摘'), h('th', {}, '重さ'), h('th', {}, '場所'), h('th', {}, '確認役'), h('th', {}, 'メモ')), rows) : h('p', {}, '問題は見つかりませんでした。'),
    ins.merged && ins.merged.length ? h('p', { class: 'small muted' }, `同じ問題だったので1件にまとめた指摘: ${ins.merged.map((m) => `${m.id} → ${m.into}`).join('、')}`) : null);
}

async function runView(show, name, id, tab = '') {
  const d = await api('GET', `/api/run?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`);
  const live = await api('GET', `/api/activity?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`).catch(() => null);
  const cv = ((await api('GET', `/api/council?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`).catch(() => null)) || { councils: [] }).councils;
  const liveCouncil = cv.find((c) => c.live);
  const ins = d.files.includes('loop/inspection.json')
    ? await api('GET', `/api/file?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent('loop/inspection.json')}`).then((r) => JSON.parse(r.text)).catch(() => null) : null;
  const s = d.state; const b = d.brief;
  const msg = h('span', { class: 'small' });
  const act = async (what, label) => {
    msg.textContent = `${label}…`;
    try { await api('POST', `/api/${what}`, { project: name, id }); msg.textContent = `${label}しました`; render(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; if (what === 'resume') render(); }
  };
  // A safety stop can be a detector error; the re-check reads the saved logs again and clears only a false alarm.
  const recheck = async () => {
    msg.textContent = '調べ直しています…';
    try {
      const r = await api('POST', '/api/recheck', { project: name, id });
      msg.textContent = r.cleared ? '誤判定でした。続きから再開できます。' : `止めたままにします: ${r.message}`;
      if (r.cleared) render();
    } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const preflight = async () => {
    msg.textContent = '事前確認を始めています…';
    try { await api('POST', '/api/preflight', { project: name }); msg.textContent = '事前確認を始めました。結果はプロジェクトの「設定と取り込み」に出ます。'; } catch (e) { msg.textContent = e.message; msg.className = 'err'; }
  };
  const running = b.status === 'running';
  const wrapping = !running && d.stoppable; // the result stands; the learning step (or the clean-up) is still at work
  const stop = () => act('stop', '停止を伝え');
  const starting = d.press?.phase === 'starting';
  const at = d.situation;
  const after = at.tone === 'work' ? null : await afterRunCard(name, id, d, { recheck, resume: () => act('resume', '再開'), preflight, msg });
  // The buttons of a stopped run are in the card that says why it stopped; here only "stop", and the run's own state.
  const looks = { name, look: d.look, project: d.project };
  const paid = s && s.config.build.auth === 'subscription';
  const toCheck = !!d.explain?.actions.some((a) => a.kind === 'audit-again'); // done, but for something nobody could look at
  // The top of the page answers three things in order: what is going on, what the person does, and how far it is.
  const nowDoing = running && live && live.roles.length === 1 && live.roles[0].summary ? live.roles[0].summary.intent || live.roles[0].summary.now?.text : null;
  const fact = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const head = h('section', { class: `situation t-${at.tone}` },
    crumbs([titleOf(looks), `#/p/${enc(name)}`, looks], [id]),
    h('div', { class: 'row spread' }, h('div', { class: 'row', role: 'status' }, stateWord(at), at.since ? h('span', { class: 'small muted' }, at.tone === 'work' ? `${mins(Date.now() - at.since)}経過` : ago(at.since)) : null),
      d.stoppable && at.word !== '停止中' ? h('button', { class: 'quiet', onclick: stop }, wrapping ? '後片付けを止める' : '停止する') : null),
    h('h1', {}, at.title),
    nowDoing ? h('p', { class: 'doing' }, nowDoing) : null,
    h('p', { class: 'next' }, at.next),
    after?.act ?? null,
    b.quiet ? h('p', { class: 'small muted' }, 'しばらく記録が増えていませんが、動いています。役が残したファイルを調べているときは、数分かかることがあります。') : null,
    running ? roleLines(b) : null,
    at.tone === 'work' ? null : pressCard(name, d.press),
    h('dl', { class: 'facts' }, fact('合格', passes(b.passHistory, b.criteria)), fact('費用', costBar(b.costUsd, b.maxCostUsd, paid)), fact('作業時間', mins(s?.elapsedMs)), s?.config ? fact('進め方', pbName(s.config.playbook || 'build')) : null),
    s?.kept?.length ? h('p', { class: 'small warn' }, `作業フォルダを戻す前に、そのときの中身を残しました（あなたが途中で直したものも入っています）: ${s.kept.map((k) => k.ref).join('、')}（git checkout <名前> -- . で取り出せます）`) : null,
    s?.skipped?.length ? h('p', { class: 'small warn' }, `事前確認が通らず、外した役があります: ${s.skipped.map((k) => `${roleName(k.role)}（${modelName(k.model)}、${k.round ? k.round + '巡' : '開始前'}）`).join('、')}。ほかの役はそのまま進めました。`) : null,
    msg);
  // Opening the newest finished run is seeing it: it stops asking for attention.
  const mine = lastProjects.find((p) => p.name === name);
  if (b.status === 'done' && mine && mine.runs[0]?.id === id && mine.look.seen !== id) setLook(name, { seen: id }).catch(() => null);

  const runs = [];
  for (const r of s?.lensRuns ?? []) runs.push(['開始前', r]);
  for (const a of s?.attempts ?? []) for (const r of a.runs) runs.push([`${a.round}巡${a.attempt > 1 ? '（やり直し）' : ''}`, r]);
  const model = (role, r) => { if (r && r.model) return r.model; const c = s?.config; if (!c) return ''; if (role === 'council' || role === 'chair') return ''; return d.models[role] || ''; };
  const runTable = h('table', {}, h('tr', {}, h('th', {}, '巡'), h('th', {}, '役'), h('th', {}, 'モデル'), h('th', { class: 'num' }, '時間'), h('th', { class: 'num' }, '費用'), h('th', {}, '終了'), h('th', { class: 'num' }, 'フォルダ外（通った数）')),
    runs.map(([k, r]) => h('tr', {}, h('td', {}, k), h('td', {}, seatName(r)), h('td', {}, modelChip(model(r.role, r)), h('span', { class: 'small muted' }, effortNote(d.efforts[r.role]))), h('td', { class: 'num' }, mins(r.durationMs)), h('td', { class: 'num' }, usd(r.costUsd)), h('td', { title: r.endReason }, END[r.endReason] || r.endReason),
      h('td', { class: 'num' + (r.escapes ? ' err' : '') }, r.discarded ? '捨ててやり直し' : `${r.outsideAttempts}（${r.escapes}）`))));
  const thrown = runs.map(([, r]) => r).filter((r) => r.discarded);
  const thrownNote = thrown.length ? h('div', { class: 'small' }, h('p', {}, '次の役は、作業フォルダの外に触れたように見えるコマンドを使ったので、成果を捨てて最初からやり直しました。費用は合計に入っています。'),
    h('ul', {}, thrown.map((r) => h('li', {}, `${seatName(r)}: `, h('code', {}, (r.flagged || []).join(' / ')))))) : null;
  const TRIG = { flat: '横ばい', persistent: '居座る指摘', regression: '後退', lead: '設計役の申し出' };
  const councils = (s?.councils ?? []).map((c) => h('li', {}, `${c.round}巡の前: ${c.triggers.map((t) => TRIG[t.kind] || t.kind).join('、')}（${usd(c.costUsd)}、委員 ${c.members.map(modelName).join(' / ')}${c.dissent ? `、反証役 ${modelName(c.dissent)}` : ''}、議長 ${modelName(c.chair)}）`,
    h('div', { class: 'small muted' }, c.triggers.map((t) => t.detail).join(' / '))));
  const switches = (s?.switches ?? []).map((w) => h('li', {}, `${w.round}巡のあと: ${pbName(w.from)} → ${pbName(w.to)}（${w.reason}）`));
  const judged = (s?.attempts ?? []).filter((a) => a.judgement).map((a) => h('li', {}, `${a.round}巡: ${JUDGE[a.judgement.state] || a.judgement.state}（合格 ${a.judgement.passCount}）`, h('span', { class: 'small muted' }, ` ${a.judgement.reason}`)));

  const viewer = h('div');
  const files = h('div', { class: 'files' }, d.files.map((f) => h('a', { href: '#', onclick: async (e) => {
    e.preventDefault();
    try { const { text } = await api('GET', `/api/file?project=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(f)}`); viewer.replaceChildren(h('h3', {}, f), f.endsWith('.json') ? h('pre', {}, text) : markdown(text)); }
    catch (err) { viewer.replaceChildren(h('p', { class: 'err' }, err.message)); }
  } }, f)));

  const base = `#/r/${enc(name)}/${enc(id)}`;
  const top = [head, tabs(base, [['', '状況'], ['log', 'くわしい記録']], tab)];
  if (tab !== 'log') {
    const roles = live ? live.roles : [];
    const lastRun = runs.length ? runs[runs.length - 1][1] : null;
    /** Who a log belongs to: a role at work, else the one that ended last. */
    const seatOf = (act) => b.active.find((a) => a.log === act.log) || { role: act.role, model: lastRun ? model(lastRun.role, lastRun) : null };
    // The open stop: the person's choice, else what is at work now. Closing it is a choice too.
    const stopKey = `${name}|${id}`;
    const chosen = openStop.has(stopKey) ? openStop.get(stopKey) : liveCouncil ? `council-${liveCouncil.round}` : running && b.active.length ? b.active[0].log : null;
    const roleWork = async () => {
      if (!chosen) return null;
      const c = cv.find((x) => `council-${x.round}` === chosen);
      if (c) return h('div', { class: 'stop-work' }, councilCard(c));
      let act = roles.find((x) => x.log === chosen);
      if (!act) {
        const key = `${stopKey}|${chosen}`;
        try { act = roleCache.get(key) ?? (await api('GET', `/api/activity?project=${enc(name)}&id=${enc(id)}&log=${enc(chosen)}`)).roles[0]; } catch (e) { return h('p', { class: 'stop-work small muted' }, `${e.message}。`); }
        if (!act.running) roleCache.set(key, act);
      }
      const run = runs.map(([, r]) => r).find((r) => logOf(r) === chosen);
      const seat = run ? { ...run, model: model(run.role, run) } : seatOf(act);
      return activityCard(name, id, act, seat, false, d.skills.seats.find((x) => x.log === chosen), true);
    };
    const drawn = new Set();
    const line = pipeline(s, b.active, running, d.models, d.efforts, { key: chosen, drawn, panel: await roleWork(), press: (key) => { openStop.set(stopKey, chosen === key ? null : key); render(); } });
    // Work that has no stop on the line (a run that has only just begun) keeps a section of its own.
    const loose = running && !liveCouncil ? roles.filter((x) => !drawn.has(x.log)) : [];
    show(top, chainNote(name, d.chainOf), heldCard(s?.held), after?.why, d.work && !d.stoppable && (b.status === 'done' || toCheck) ? branchCard(name, id, d.work, toCheck) : null, d.report && !d.stoppable ? reportCard(d.report, b.status, toCheck ? d.explain : null) : null, d.stoppable ? null : productCard(name, id, d.product), d.work && !d.stoppable && b.status !== 'done' && !toCheck ? branchCard(name, id, d.work) : null,
      d.fixes?.work ? branchCard(name, d.fixes.workRun, d.fixes.work) : null, d.fixes?.chain ? fixProgressCard(name, id, d, ins) : null, d.stoppable || !d.project ? null : await nodeCard(name), d.questions && d.questions.length && !d.stoppable && !starting ? questionsCard(name, id, d.questions, isInspect(s)) : null, line, ins ? inspectionCard(ins, s.config.playbook === 'review' ? '全体レビューの結果' : undefined) : null,
      isInspect(s) && s.final?.kind === 'done' && d.fixes?.groups && !d.stoppable ? fixCard(name, id, s, d, ins, d.pay.run) : null, ...loose.map((act) => activityCard(name, id, act, seatOf(act), roles.length > 1, d.skills.seats.find((x) => x.log === act.log))), after?.steps);
    return running || d.stoppable || starting || d.fixes?.chain?.running ? 4000 : 15000;
  }
  show(top,
    d.rules?.length ? h('p', { class: 'small muted' }, `この実行に渡したルール: ${d.rules.map((r) => r.split('@')[0]).join('、')}`) : null,
    s ? skillCard(name, d.skills, runs.map(([k, r]) => ({ when: k, ...r }))) : null,
    h('div', { class: 'card' }, h('h2', {}, '役ごとの実行'), runs.length ? h('div', {}, runTable, thrownNote) : h('p', { class: 'muted' }, 'まだ役は動いていません。'), judged.length ? h('div', {}, h('h3', {}, '判定の経過'), h('ul', {}, judged)) : null,
      switches.length ? h('div', {}, h('h3', {}, '進め方の切り替え'), h('ul', {}, switches)) : null,
      (s?.learned ?? []).length ? h('div', {}, h('h3', {}, 'この実行に渡した学び'), h('ul', {}, s.learned.map((i) => h('li', { class: 'small' }, `${i.id}（確信度 ${i.confidence}）${i.when} → ${i.do}`)))) : null,
      (s?.learnLog ?? []).length ? h('div', {}, h('h3', {}, '実行のあとで学んだこと'), h('ul', {}, s.learnLog.map((l) => h('li', { class: 'small' }, l)))) : null,
      councils.length ? h('div', {}, h('h3', {}, '評議会'), h('ul', {}, councils), h('p', { class: 'small muted' }, '決定と各委員の答えは「報告と監査」の loop/councils にあります。')) : null),
    ...cv.filter((c) => !c.live).map((c) => h('details', { class: 'card', 'data-key': `council|${id}|${c.round}` }, h('summary', {}, `評議会（${c.round}巡の前）の委員ごとの答え`), councilCard(c))),
    h('div', { class: 'two' },
      h('div', { class: 'card' }, h('h2', {}, '引き継ぎメモ（STATUS.md）'), d.status ? markdown(d.status) : h('p', { class: 'muted' }, 'まだありません。')),
      h('div', { class: 'card' }, h('h2', {}, '報告と監査'), d.files.length ? files : h('p', { class: 'muted' }, 'まだありません。'), viewer)),
    h('div', { class: 'card' }, h('h2', {}, '進行役のログ'), d.log !== null ? h('pre', {}, d.log || '（まだ出力なし）') : h('p', { class: 'muted small' }, 'この画面から起動した実行だけ表示できます。')));
  return 0; // a page to read: no refresh under the reader's eyes
}

async function newView(show) {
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
  const critFile = readButton('.json', (t) => {
    try { const c = JSON.parse(t); rows.replaceChildren(); for (const it of c.items || []) addRow(it); err.textContent = ''; plan(); } catch (e) { err.textContent = 'criteria.json を読めません: ' + e.message; }
  });
  const items = () => [...rows.children].map((tr) => { const i = tr.querySelectorAll('input'); return { id: i[0].value.trim(), text: i[1].value.trim(), how: i[2].value.trim(), required: i[3].checked }; }).filter((x) => x.id || x.text);

  // What pressing the button will do, from what is filled in: said before it is pressed.
  const what = h('p', { class: 'small' });
  const submit = h('button', { class: 'primary' }, 'プロジェクトを作成');
  let armed = false;
  const plan = () => {
    armed = false;
    const wish = !!f.wish.value.trim(); const spec = !!f.spec.value.trim(); const crit = items().length > 0;
    what.className = 'small';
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

  submit.addEventListener('click', async () => {
    const wish = f.wish.value.trim();
    if (wish && !armed) { armed = true; submit.textContent = '作成して、' + payAsk((def.presets.find((p) => p.id === f.preset.value) || def).pay.draft, '1', '草案を作る'); return; }
    const its = items();
    const name = f.name.value.trim();
    const body = {
      name, title: f.title.value, folder: f.folder.value.trim(), wish, spec: f.spec.value, rules: f.rules.value,
      criteria: its.length ? JSON.stringify({ schema: 1, title: name || 'project', items: its }) : '',
      options: {
        preset: f.preset.value, buildModel: f.build.value.trim(), coderModel: f.coder.value.trim(), auditModel: f.audit.value.trim(), singleBuilder: f.single.checked, specReview: f.specReview.checked, codeReview: f.codeReview.checked, council: f.council.checked,
        maxCostUsd: Number(f.cap.value), maxRounds: Number(f.rounds.value),
        allowRead: f.allowRead.value.split('\n').map((x) => x.trim()).filter(Boolean), requireCmds: f.cmds.value.split(',').map((x) => x.trim()).filter(Boolean),
        toolkits: f.kits.filter((k) => k.box.checked).map((k) => k.name),
      },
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

  show(crumbs(['新しいプロジェクト']), h('h1', {}, '新しいプロジェクト'),
    h('p', { class: 'small muted' }, '要望と仕様は両方書けます。仕様と合格基準がそろっていれば、すぐ作れるプロジェクトになります。要望を書くと、聞き取り役が（仕様があればそれをもとに）草案を書き、あなたが直して承認します。手元に既にあるフォルダは ', h('a', { href: '#/import' }, '「フォルダを取り込む」'), ' から写して登録します。'),
    h('div', { class: 'card' }, h('h2', {}, '名前と場所'),
      h('div', { class: 'two' }, h('div', {}, h('label', {}, '名前（フォルダと記録の名前。あとから変えられません）'), f.name), h('div', {}, h('label', {}, '表示名'), f.title)),
      h('label', {}, '作業フォルダ'), h('div', { class: 'row field-row' }, f.folder, chooseButton(f.folder, { message: '作業フォルダを選んでください（新しく作ることもできます）' })),
      h('p', { class: 'small muted' }, `既にファイルがあるフォルダを指定すると、写さずにそのまま使います（実行の前に git の状態を確かめ、今のブランチにコミットを積みます）。記録は ${def.workBase}/<名前>-studio-runs に入ります。`)),
    h('div', { class: 'card' }, h('h2', {}, '作りたいもの'), h('label', {}, '要望'), f.wish,
      h('div', { class: 'row spread' }, h('label', {}, '仕様'), specFile), f.spec),
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, '合格基準'), critFile),
      h('p', { class: 'small muted' }, '「完了」の意味です。監査役が1項目ずつ、確かめ方に書いた方法で判定します。必須の項目がすべて合格すると完了です。要望を書いたときは空でも構いません（聞き取り役が書きます）。'),
      h('table', { class: 'crit' }, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, '内容'), h('th', {}, '確かめ方'), h('th', {}, '必須'), h('th'))), rows),
      h('button', { onclick: () => addRow() }, '行を追加')),
    h('div', { class: 'card' }, h('h2', {}, 'プロジェクトの決まり'), f.rules,
      h('p', { class: 'small muted' }, '言語ごとの書き方やフォルダ構成は、', h('a', { href: '#/rules' }, 'ルール'), 'の画面で共通に決められます。作ったあと、プロジェクトの設定で変えることもできます。')),
    h('div', { class: 'card' }, h('h2', {}, '進め方'),
      h('label', { class: 'check' }, f.single, '1人で作る（オフ: 設計 → コーディング → 独立レビュー → 修正）'),
      h('label', {}, 'モデルの組み合わせ'), f.preset,
      h('div', { class: 'two' }, h('div', {}, h('label', {}, '設計（作る役）のモデル'), f.build), h('div', {}, h('label', {}, 'コーディングのモデル'), f.coder)),
      h('label', {}, '監査のモデル'), f.audit,
      h('label', { class: 'check' }, f.council, '行き詰まったら評議会を開く（横ばい、居座る指摘、後退、設計役の申し出。委員が答え、反証役が弱点を突き、議長が決めます。1回 最大 $3.5、1実行で2回まで）'),
      h('label', { class: 'check' }, f.specReview, '開始前に仕様レビュー（EGM、1回 約2ドル）'),
      h('label', { class: 'check' }, f.codeReview, '監査のあとにもコードレビュー（ponytail、1回 約0.3ドル）'),
      h('div', { class: 'row' }, h('span', {}, '費用の上限（既定）$'), f.cap, h('span', {}, '巡数の上限'), f.rounds),
      h('label', {}, '読み取り専用で見せるフォルダ（道具の置き場。1行に1つ）'), f.allowRead, chooseButton(f.allowRead, { kind: 'any', message: '役に読み取り専用で見せるフォルダを選んでください', start: ' ', put: addLine }),
      h('label', {}, '事前確認で動くことを確かめるコマンド（カンマ区切り）'), f.cmds,
      h('label', {}, '道具の組（選んだ道具に要る場所とライブラリの取得先だけを開けます。ホームフォルダは読めないまま、API キーは役のコマンドから見えません）'),
      ...f.kits.map((k) => h('label', { class: 'check' }, k.box, k.detail))),
    what, err, submit);
  return 0;
}

// ---- routing -----------------------------------------------------------------------------------------------------

/** Which render is the newest: a slow answer for a page the person has left must not replace the page they are on. */
let generation = 0;
/** A button that waits for its second press must not be replaced under the person's hand. */
let holdUntil = 0;
const typing = () => Date.now() < holdUntil || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement?.tagName) && view.contains(document.activeElement);

async function render(auto = false) {
  clearTimeout(timer);
  const mine = ++generation;
  // An automatic refresh that comes back while the person is at a button or a field waits for the next one.
  const shown = (...nodes) => { if (mine === generation && !(auto && typing())) show(...nodes); };
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  let again = 0;
  try {
    versionBanner();
    renderSide();
    if (parts[0] === 'new') again = await newView(shown);
    else if (parts[0] === 'import') again = await importView(shown);
    else if (parts[0] === 'vms') again = await vmsView(shown);
    else if (parts[0] === 'archive') again = await archiveView(shown);
    else if (parts[0] === 'ai') again = await aiView(shown);
    else if (parts[0] === 'instructions') again = await instructionsView(shown);
    else if (parts[0] === 'usage' && parts[1]) again = await usageView(shown, parts[1]);
    else if (parts[0] === 'rules') again = await rulesView(shown);
    else if (parts[0] === 'skills') again = await skillsView(shown);
    else if (parts[0] === 'p' && parts[1]) again = await projectView(shown, parts[1], parts[2]);
    else if (parts[0] === 'r' && parts[1] && parts[2]) again = await runView(shown, parts[1], parts[2], parts[3]);
    else again = await projectsView(shown);
  } catch (e) { shown(h('p', { class: 'err' }, e.message)); again = 15000; } // e.g. the studio is being restarted
  if (!again || mine !== generation) return;
  const later = () => { if (typing()) timer = setTimeout(later, 1500); else render(true); };
  timer = setTimeout(later, again);
}
window.addEventListener('hashchange', () => render());
// Safari gives a pressed button no focus: without this a refresh between press and release would swallow the click.
view.addEventListener('pointerdown', () => { holdUntil = Math.max(holdUntil, Date.now() + 1500); });
initSide();
render();
