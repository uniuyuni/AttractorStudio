/* Whether the skills given to a run's roles came into use (src/skillUse.ts). */

const skillUsed = (s) => s.read || s.said !== null;
/** Why we say so: what the log shows, or only what the role says. */
const skillProof = (s) => [s.read ? 'スキルのファイルを開いた記録あり' : '役の申告', s.said].filter(Boolean).join('、');

/** The skills a role was given and has not used, in one line; the used ones stand in the flow of its work. */
function skillLine(seat) {
  const idle = seat.skills.filter((s) => !skillUsed(s));
  return !idle.length ? null : h('div', { class: 'chips idle-skills' }, h('span', { class: 'small muted' }, seat.ended ? '渡したが、使った記録のないスキル:' : 'まだ使っていないスキル:'), idle.map((s) => h('span', { class: 'chip' }, s.name)));
}

function skillCard(name, use, runs) {
  const who = (seat) => { const r = runs.find((x) => (x.recordPath || '').endsWith(`${seat.log}.record.json`)); return `${r ? `${r.when}の` : ''}${seatName(r || seat)}`; };
  const names = [...new Set([...use.chosen, ...use.seats.flatMap((x) => x.skills.map((s) => s.name))])];
  const rows = names.map((n) => {
    const given = use.seats.flatMap((seat) => seat.skills.filter((s) => s.name === n).map((s) => ({ seat, s })));
    const used = given.filter((g) => skillUsed(g.s)); const not = given.filter((g) => !skillUsed(g.s));
    const live = not.some((g) => !g.seat.ended);
    return h('tr', {}, h('td', {}, h('b', {}, n), use.chosen.includes(n) ? null : h('div', { class: 'small muted' }, 'studio の標準')),
      h('td', { class: used.length ? 'ok' : 'muted' }, used.length ? '✓ 使った' : !given.length ? 'まだ渡していません' : live ? 'まだ使っていません' : '使った記録なし'),
      h('td', { class: 'small' }, used.map((g) => h('div', {}, `${who(g.seat)}（${skillProof(g.s)}）`)),
        not.length ? h('div', { class: 'muted' }, `渡したが、使った記録がない役: ${not.map((g) => `${who(g.seat)}${g.seat.none ? `（${g.seat.none}）` : ''}`).join('、')}`) : null));
  });
  return h('div', { class: 'card' }, h('h2', {}, 'スキル'),
    use.chosen.length ? null : h('p', { class: 'small' }, 'この実行には、あなたのスキルを渡していません。取り込んで承認しただけでは使われません。', h('a', { href: `#/p/${enc(name)}/settings` }, 'プロジェクトの設定'), 'の「スキル」で、渡す役を選んでください（次の実行から効きます）。'),
    rows.length ? h('table', {}, h('tr', {}, h('th', {}, '名前'), h('th', {}, '使ったか'), h('th', {}, 'どの役が、なぜ')), rows) : null,
    rows.length ? h('p', { class: 'small muted' }, '役は、作業に合うスキルだけを使います。短いスキルは指示に全文が入るので、使ったかは役の申告でしか分かりません。大きいスキルは、ファイルを開いた記録でも分かります。') : null);
}
