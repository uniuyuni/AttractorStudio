/* The talk on the page for a new project: the person works out with the concierge what to make, and takes its draft into the fields. */

const DRAFT_LABEL = { name: '名前', title: '表示名', wish: '要望', spec: '仕様', criteria: '合格基準' };

/**
 * `fields.read()` gives what stands on the page, `fields.write(draft)` puts a draft there. The card asks for news by
 * itself while an answer is being written: drawing the whole page again would lose what the person typed.
 */
async function consultCard(pay, fields) {
  let talk = await api('GET', '/api/consult');
  const list = h('div', { class: 'chat' });
  const box = h('textarea', { class: 'short', placeholder: '例: 写真の色を直す小さなアプリがほしい。何から決めればいい？' });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); });
  const msg = h('span', { class: 'small' });
  const go = h('button', { class: 'primary', onclick: () => send() }, '相談する');
  const clear = h('span');
  const fail = (e) => { msg.textContent = e.message; msg.className = 'err'; };

  async function act(url, body = {}) {
    msg.textContent = ''; msg.className = 'small';
    try { await api('POST', url, body); talk = await api('GET', '/api/consult'); draw(); } catch (e) { fail(e); }
  }
  async function send(text) {
    const t = (text ?? box.value).trim();
    if (!t || talk.thinking) return;
    const before = talk.entries.length;
    await act('/api/consult', { text: t, form: fields.read() });
    if (text === undefined && talk.entries.length > before) box.value = '';
  }

  function draftBox(d) {
    const keys = Object.keys(DRAFT_LABEL).filter((k) => d[k] !== undefined);
    const text = (k) => (k === 'criteria' ? d.criteria.map((c) => `${c.id}  ${c.text}（確かめ方: ${c.how}）`).join('\n') : d[k]);
    let before = null;
    const put = h('button', { onclick: () => {
      if (before) { fields.write(before); before = null; put.textContent = '下の欄に入れる'; note.textContent = '元に戻しました。'; return; }
      // A finished specification takes the place of the wish: with a wish left there, making the project would pay for another draft.
      const now = fields.read(); const done = d.spec && d.criteria && d.wish === undefined && now.wish;
      const next = done ? { ...d, wish: '' } : d;
      before = Object.fromEntries(Object.keys(next).map((k) => [k, now[k]]));
      fields.write(next); put.textContent = '元に戻す'; note.textContent = '下の欄に入れました。直してから作成できます。' + (done ? '要望は仕様にまとまったので、空にしました。' : '');
    } }, '下の欄に入れる');
    const note = h('span', { class: 'small muted' });
    return h('div', { class: 'q' }, h('details', {}, h('summary', {}, `下書き: ${keys.map((k) => DRAFT_LABEL[k]).join('、')}`), keys.map((k) => h('div', {}, h('b', { class: 'small' }, DRAFT_LABEL[k]), h('div', { class: 'plain' }, text(k))))),
      h('div', { class: 'row' }, put, note));
  }

  /** What it is looking up; changes while the person waits. */
  const looking = h('span');
  const showLooking = () => { looking.textContent = talk.looking ? `${talk.looking} ` : ''; };
  function draw() {
    showLooking();
    const last = talk.entries.at(-1);
    list.replaceChildren(...talk.entries.map((e) => {
      // Only the newest question is still open.
      const b = chatBubble(e === last && !talk.thinking ? e : { ...e, question: undefined }, send);
      if (e.sources) b.append(h('div', { class: 'small sources' }, '調べたページ: ', e.sources.map((x, i) => [i ? '、' : '', h('a', { href: x.url, target: '_blank', rel: 'noreferrer noopener' }, x.title)])));
      if (e.draft) b.append(draftBox(e.draft));
      if (e.problems) b.append(h('p', { class: 'small warn' }, '返事の一部は使えませんでした: ' + e.problems.join(' / ')));
      return b;
    }));
    if (talk.thinking) list.append(h('p', { class: 'small muted' }, '窓口役が考えています（数十秒。調べ物をするときは数分）… ', looking, h('button', { class: 'quiet', onclick: (e) => { e.currentTarget.disabled = true; act('/api/consult-stop'); } }, '止める')));
    else if (last?.from === 'person') list.append(h('p', { class: 'small warn' }, '答えが返りませんでした。', h('button', { class: 'quiet', onclick: () => send(last.text) }, 'もう一度聞く')));
    list.hidden = !talk.entries.length; go.disabled = talk.thinking;
    clear.replaceChildren(...(talk.entries.length ? [twoPress('会話を消す', 'もう一度押すと消えます', () => act('/api/consult-clear'), 'quiet')] : []));
    list.scrollTop = list.scrollHeight;
    if (talk.thinking) setTimeout(news, 2000);
  }
  async function news() {
    if (!el.isConnected) return;
    try {
      const next = await api('GET', '/api/consult');
      const same = next.thinking && next.entries.length === talk.entries.length;
      talk = next;
      if (same) { showLooking(); setTimeout(news, 2000); } else draw();
    } catch (e) { fail(e); setTimeout(news, 5000); }
  }

  const el = h('div', { class: 'card' }, h('h2', {}, 'AI に相談する'),
    h('p', { class: 'small muted' }, '何を作るかが決まっていなくても、ここで相談しながら決められます。窓口役が読むのは、この会話、下の欄、ウェブのページだけです（調べるときは、検索の言葉が外に出ます）。まとまると下書きを出し、あなたが押すと下の欄に入ります。1回の返事は' + (pay.consult === 'subscription' ? 'サブスクの枠で、最大 $0.60 相当です。' : ' API 利用分で最大 $0.60 です。') + '⌘+Enter で送れます。'),
    list, box, h('div', { class: 'row' }, go, clear, msg));
  draw();
  return { el, talked: () => talk.entries.length > 0 };
}
