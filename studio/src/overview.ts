/**
 * What a person watching several projects needs in one place: which projects ask something of them, and how each kind
 * of work is paid. Read from the records; for the GUI only, nothing here decides anything.
 */
import { leftToCheck } from './report.ts';
import fs from 'node:fs';
import path from 'node:path';
import { defineDraft } from './drafts.ts';
import { explainRun } from './explain.ts';
import type { Look } from './look.ts';
import { vendorOf, webCapable } from './models.ts';
import { readState, type ProjectBrief } from './projects.ts';
import { councilModels, type Roles } from './roles.ts';
import { draftFile, historyFile } from './transcripts.ts';

export interface Attention {
  kind: 'question' | 'draft' | 'history' | 'stopped' | 'done';
  title: string;
  /** Where to go: a run, or the project page when absent. */
  run?: string;
  /** The person can say "seen"; a question or a draft stays until it is answered. */
  dismissable: boolean;
}

const DAY = 86_400_000;
/** An ended run nobody looked at stops asking after a while: old records should not fill the list. */
const STOPPED_DAYS = 7;
const DONE_DAYS = 2;

const newer = (a: string, b: string) => fs.existsSync(a) && (!fs.existsSync(b) || fs.statSync(a).mtimeMs > fs.statSync(b).mtimeMs);

export function attentionOf(p: ProjectBrief, look: Look, now = Date.now()): Attention[] {
  const out: Attention[] = [];
  for (const r of p.runs) if (r.status === 'waiting') out.push({ kind: 'question', title: '質問に答えると続きます', run: r.id, dismissable: false });
  if (fs.existsSync(path.join(defineDraft(p.runsRoot), 'spec.md'))) out.push({ kind: 'draft', title: '仕様と合格基準の草案ができています', dismissable: false });
  if (newer(draftFile(p.runsRoot), historyFile(p.runsRoot))) out.push({ kind: 'history', title: '以前の会話の要約ができています', dismissable: false });
  const last = p.runs[0];
  if (last && look.seen !== last.id && last.status !== 'running' && last.status !== 'waiting' && last.status !== 'new') {
    const age = now - last.lastActivity;
    if (last.status === 'done') { if (age < DONE_DAYS * DAY) out.push({ kind: 'done', title: '完了しました', run: last.id, dismissable: true }); }
    else if (age < STOPPED_DAYS * DAY) out.push({ kind: 'stopped', title: explainRun(readState(path.join(p.runsRoot, 'runs', last.id)), last.status, null, leftToCheck(path.join(p.runsRoot, 'runs', last.id), readState(path.join(p.runsRoot, 'runs', last.id))))?.title ?? '止まっています', run: last.id, dismissable: true });
  }
  return out;
}

export type Pay = 'subscription' | 'apiKey' | 'mixed';
/** How the next work is paid, so that no button promises an API charge to a person on a subscription (or hides one). */
export interface PayInfo { run: Pay; chat: Pay; dispatch: Pay; draft: Pay; consult: Pay }

export function payInfo(roles: Roles, own: { buildModel?: string; coderModel?: string; auditModel?: string } = {}): PayInfo {
  const pay = (models: (string | undefined)[]): Pay => {
    const kinds = new Set(models.filter((m): m is string => !!m).map((m) => roles.billing[vendorOf(m)]));
    return kinds.size > 1 ? 'mixed' : [...kinds][0]!;
  };
  const build = own.buildModel || roles.build.model;
  return {
    run: pay([build, own.coderModel || roles.coder?.model, own.auditModel || (roles.review?.model ?? roles.audit.model), own.auditModel || roles.audit.model, ...councilModels(roles.council)]),
    chat: pay([(roles.concierge ?? roles.dispatch ?? roles.build).model]), dispatch: pay([(roles.dispatch ?? roles.build).model]), draft: pay([roles.build.model]),
    consult: pay([webCapable(roles.concierge ?? roles.dispatch ?? roles.build).model]),
  };
}
