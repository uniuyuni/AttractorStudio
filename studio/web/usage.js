// AttractorStudio GUI, part 7: what is left. The bar at the bottom of every page, and one page per vendor. No innerHTML.
'use strict';

/** The vendors' own pages: the figures there are the ones that count. */
const USAGE_PAGES = {
  anthropic: { plan: 'https://claude.ai/settings/usage', api: 'https://platform.claude.com/settings/billing' },
  openai: { plan: 'https://chatgpt.com/codex/settings/usage', api: 'https://platform.openai.com/settings/organization/billing/overview' },
  google: { plan: 'https://antigravity.google/docs/cli/commands/usage', api: 'https://aistudio.google.com/usage' },
};
const SHORT = { anthropic: 'Claude', openai: 'Codex', google: 'Gemini' };
const WINDOW_JA = { '5h': '5時間', week: '週' };
const windowName = (w) => WINDOW_JA[w.kind] || (w.minutes ? `${Math.round(w.minutes / 60)}時間` : '枠');
const resetText = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '不明');
/** A window whose reset has passed since it was read says nothing about now. */
const over = (w) => w.resetsAt && Date.parse(w.resetsAt) < Date.now();
const level = (pct) => (pct <= 10 ? 'low' : '');
const meter = (w) => { const m = h('meter', { min: '0', max: '100', low: '10', high: '30', optimum: '100', 'aria-hidden': 'true' }); m.value = w.leftPct; return m; };

function usageChip(u) {
  const main = u.plan.windows.filter((w) => !w.scope);
  const b = u.api.balance;
  const parts = main.map((w) => (over(w) ? h('span', { class: 'muted' }, `${windowName(w)} 更新待ち`) : h('span', { class: level(w.leftPct) }, `${windowName(w)} `, meter(w), ` ${Math.floor(w.leftPct)}%`)));
  if (!main.length && u.vendor !== 'google' && u.plan.triedAt) parts.push(h('span', { class: 'muted' }, 'サブスク -'));
  if (b) parts.push(h('span', { class: b.usd && b.leftUsd / b.usd <= .1 ? 'low' : '' }, `API 残り約${usd(b.leftUsd)}`));
  else if (u.api.monthUsd) parts.push(h('span', {}, `API 今月${usd(u.api.monthUsd)}`));
  if (!parts.length) parts.push(h('span', { class: 'muted' }, u.vendor === 'google' ? '見方' : u.plan.triedAt ? '-' : '確認中…'));
  const title = main.map((w) => `${windowName(w)}の枠: 残り ${w.leftPct}%、${resetText(w.resetsAt)} に戻る`).concat(u.plan.at ? `${ago(Date.parse(u.plan.at))}の数字` : [], u.plan.note || []).join('\n');
  return h('a', { href: `#/usage/${u.vendor}`, title }, h('b', {}, SHORT[u.vendor]), parts);
}

async function usageBar() {
  const bar = document.getElementById('usage');
  try { bar.replaceChildren(h('span', { class: 'muted' }, '残り'), ...(await api('GET', '/api/usage')).vendors.map(usageChip)); } catch { /* the studio is being restarted: keep the last figures */ }
}
// The first answer can come before a CLI has replied, so look again soon; after that once a minute.
usageBar(); setTimeout(usageBar, 8000); setInterval(() => { if (!document.hidden) usageBar(); }, 60_000);

async function usageView(show, vendor) {
  const [d, ai] = await Promise.all([api('GET', '/api/usage'), api('GET', '/api/defaults')]);
  const u = d.vendors.find((x) => x.vendor === vendor);
  if (!u) throw new Error('その会社は知りません');
  const page = USAGE_PAGES[vendor];
  const msg = h('span', { class: 'small', role: 'status' });
  const act = (f) => async (e) => { const el = e.currentTarget; el.disabled = true; try { await f(); await usageBar(); render(); } catch (x) { el.disabled = false; msg.textContent = x.message; msg.className = 'err'; } };
  const K = `balance|${vendor}|`;
  const amount = h('input', { type: 'text', inputmode: 'decimal', placeholder: '例: 25.40', 'aria-label': '残高（ドル）', 'data-keep': `${K}usd` });
  const keep = h('input', { type: 'number', class: 'narrow', min: '0', max: '90', step: '1', value: String(d.keepPct), 'aria-label': '残しておく割合（%）', 'data-keep': 'keep|pct' });
  const b = u.api.balance;
  const mine = ai.models.filter((m) => m.vendor === vendor);
  const used = (id) => u.models.find((m) => m.model === id);
  const rows = [...mine.map((m) => [m.id, m.label, m.price]), ...u.models.filter((m) => !mine.some((x) => x.id === m.model)).map((m) => [m.model, m.model, null])];
  show(crumbs([`${VENDOR_JA[vendor]} の残り`]), h('h1', {}, `${VENDOR_JA[vendor]} の残り`),
    h('nav', { class: 'row small' }, d.vendors.map((x) => (x.vendor === vendor ? h('b', {}, SHORT[x.vendor]) : h('a', { href: `#/usage/${x.vendor}` }, SHORT[x.vendor])))),
    h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, 'サブスクの枠'), h('span', { class: 'small muted' }, u.plan.at ? `${ago(Date.parse(u.plan.at))}の数字` : '')),
      u.plan.windows.length ? h('table', {}, h('tr', {}, h('th', {}, '枠'), h('th', {}, '対象'), h('th', {}, '残り'), h('th', {}, '戻る時刻')), u.plan.windows.map((w) => h('tr', {},
        h('td', {}, windowName(w)), h('td', {}, w.scope || 'すべてのモデル'), h('td', {}, over(w) ? '戻る時刻を過ぎました。次の確認で変わります' : [meter(w), ` ${w.leftPct}%`]), h('td', {}, resetText(w.resetsAt))))) : null,
      u.plan.note ? h('p', { class: vendor === 'google' ? 'small' : 'small warn' }, u.plan.windows.length ? `新しい数字を読めませんでした: ${u.plan.note}` : u.plan.note) : null,
      vendor === 'google' ? h('p', { class: 'small' }, 'ターミナルで agy を開いて /usage と打つと、5時間枠と週次枠の残りを見られます。') : h('p', { class: 'small muted' }, 'この契約を studio の外で使った分も含みます。画面を開いている間、5分ごとに確かめます。確認ではモデルを動かさないので、枠は減りません。'),
      h('div', { class: 'row' }, vendor === 'google' ? null : h('button', { onclick: act(() => api('POST', '/api/usage-refresh', { vendor })) }, '今すぐ確かめる'), link(page.plan, vendor === 'google' ? '見方（公式）' : '公式の使用量のページ'), msg)),
    vendor === 'google' ? null : h('div', { class: 'card' }, h('h2', {}, '使い切らないための歯止め'),
      h('p', { class: 'small' }, '枠の残りがこの割合より少ない間は、サブスクの役を新しく始めず、枠が戻るまで待ちます。待つ時間が実行の時間の上限を超えるときは、止めて知らせます。Claude と Codex に共通です。'),
      h('div', { class: 'row field-row' }, h('span', {}, '残しておく割合'), keep, h('span', {}, '%'), h('button', { onclick: act(async () => { await api('POST', '/api/usage-keep', { keepPct: Number(keep.value) }); dropKept('keep|'); }) }, '保存'), h('span', { class: 'small muted' }, '0 にすると歯止めなし。次に役を始めるときから効きます。'))),
    h('div', { class: 'card' }, h('h2', {}, 'API 利用分'),
      b ? h('p', {}, h('b', {}, `残り約 ${usd(b.leftUsd)}`), h('span', { class: 'small muted' }, `（${resetText(b.at)} に入れた ${usd(b.usd)} から、studio が使った分を引いたもの）`)) : null,
      h('p', { class: 'small' }, `今月 studio が使った額: ${usd(u.api.monthUsd)}`),
      h('p', { class: 'small muted' }, '残高は、API キーからは読めません。公式のページで見た残高をここに入れると、studio が使った分を引いて残りを出します。同じ会社の API を他で使った分は引かれないので、目安です。'),
      h('div', { class: 'row field-row' }, amount, h('button', { onclick: act(async () => { const v = Number(amount.value.trim().replace(/^\$/, '') || NaN); await api('POST', '/api/usage-balance', { vendor, usd: v }); dropKept(K); }) }, '残高を入れる'),
        b ? h('button', { class: 'quiet', onclick: act(() => api('POST', '/api/usage-balance', { vendor, usd: null })) }, '残高を消す') : null, link(page.api, '公式の残高のページ'))),
    h('div', { class: 'card' }, h('h2', {}, 'モデルごと（今月、studio で使った分）'),
      h('table', {}, h('tr', {}, h('th', {}, 'モデル'), h('th', { class: 'num' }, '入力 / 出力 $'), h('th', { class: 'num' }, '動いた回数'), h('th', { class: 'num' }, 'API の費用'), h('th', { class: 'num' }, 'サブスク（定価なら）')),
        rows.map(([id, label, price]) => { const x = used(id); return h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, price ? `${price[0]} / ${price[2]}` : '-'), h('td', { class: 'num' }, x ? x.runs : 0), h('td', { class: 'num' }, x ? usd(x.apiUsd) : '-'), h('td', { class: 'num' }, x ? usd(x.planUsd) : '-')); })),
      h('p', { class: 'small muted' }, '「サブスク（定価なら）」は請求されません。API で同じことをしたときの目安です。')));
  return 60_000;
}
