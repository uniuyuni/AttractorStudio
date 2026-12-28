/**
 * Questions a role puts to the person, and the person's answers. The lead writes them as Markdown in its work order
 * (see prompts/lead-plan.md):
 *
 *   ## Questions for the person
 *   ### Q1. Which colour space is the input?
 *   Why it matters, in a line or two (optional).
 *   - [x] sRGB only: other profiles are converted on load    <- the choice the lead made for now
 *   - [ ] Keep the embedded profile: needs ICC handling
 *
 * The GUI shows each question as a card with its options; the person picks one or writes their own answer.
 */

export interface QuestionOption { label: string; note: string; chosen: boolean }
export interface Question { id: string; text: string; detail: string; options: QuestionOption[] }
export interface Answer { id: string; choice?: number; text?: string }

export function parseQuestions(md: string): Question[] {
  const out: Question[] = [];
  let q: Question | null = null;
  for (const line of md.split('\n')) {
    const head = /^#{3,4}\s*(?:(Q\d+)[.:)]?\s*)?(.+)$/.exec(line.trim());
    if (head) { q = { id: head[1] ?? `Q${out.length + 1}`, text: head[2]!.trim(), detail: '', options: [] }; out.push(q); continue; }
    const opt = /^\s*[-*]\s*\[( |x|X)\]\s*(.+)$/.exec(line);
    if (!q) {
      // Questions written without headings: each plain list item is a question with no options.
      const item = /^\s*[-*]\s+(.+)$/.exec(line);
      if (item && !opt) out.push({ id: `Q${out.length + 1}`, text: item[1]!.trim(), detail: '', options: [] });
      continue;
    }
    if (opt) {
      const body = opt[2]!.trim();
      const cut = body.search(/:\s|\s[—–-]\s/);
      q.options.push({ label: (cut > 0 ? body.slice(0, cut) : body).trim(), note: cut > 0 ? body.slice(cut).replace(/^(:|\s[—–-])\s*/, '').trim() : '', chosen: opt[1] !== ' ' });
    } else if (line.trim()) q.detail = (q.detail ? q.detail + '\n' : '') + line.trim();
  }
  return out;
}

/** The person's answers as Markdown for the next role. Unanswered questions keep the lead's choice, said so. */
export function renderAnswers(qs: Question[], answers: Answer[]): string {
  return qs.map((q) => {
    const a = answers.find((x) => x.id === q.id);
    const opt = a?.choice !== undefined ? q.options[a.choice] : undefined;
    const own = a?.text?.trim();
    const lead = q.options.find((o) => o.chosen);
    let ans: string;
    if (opt) ans = `${opt.label}${opt.note ? ` (${opt.note})` : ''}`;
    else if (own) ans = own;
    else ans = lead ? `no answer; keep the lead's choice: ${lead.label}` : 'no answer; use your best reading and say so in the report';
    return `- ${q.id}. ${q.text}\n  Answer: ${ans}${opt && own ? `\n  The person adds: ${own}` : ''}`;
  }).join('\n') + '\n';
}
