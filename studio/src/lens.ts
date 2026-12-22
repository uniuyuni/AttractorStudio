/**
 * Review lenses: extra reviews done with procedures other people built and many use (kept under vendor/).
 * A lens is one confined run in a fresh session; it reports, it never changes the project.
 *   code-review : ponytail-review on a copy of the project (diff against `.prev/` when present)
 *   spec-review : EGM Goldfish review of a specification or design document, with fresh-context subagents
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frame, loadFixedRules, type Skill } from './context.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';

export const VENDOR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor');
export type LensName = 'code-review' | 'spec-review';
export const LENSES: readonly LensName[] = ['code-review', 'spec-review'];

export interface LensPlan {
  role: string;
  prompt: string;
  /** Read-only folders the lens needs besides its workdir. */
  extraReadable: string[];
  /** File (relative to the workdir) where the lens is told to leave its report, if any. */
  reportFile: string | null;
  /** Folders to copy into the scratch workdir before the run (subagents can only read inside the workdir). */
  stage: { from: string; to: string }[];
}

/** Name of the procedure folder inside the scratch workdir. */
export const EGM_STAGED = '.egm';

export function stageLens(plan: LensPlan): void {
  for (const s of plan.stage) { fs.rmSync(s.to, { recursive: true, force: true }); fs.cpSync(s.from, s.to, { recursive: true }); }
}

export interface LensOptions {
  /** The person's standing instructions (context.ts). */
  person?: string;
  /** Target document for spec-review, relative to the workdir. */
  target?: string;
  /** Extra context files for spec-review, relative to the workdir. */
  context?: string[];
  /** EGM step preset; `feature_spec` reviews a document that has no implementation plan. */
  step?: string;
  /** Scratch workdir (absolute); the EGM procedure is staged inside it. */
  workdir?: string;
  specFile?: string;
  vendorDir?: string;
  promptsDir?: string;
}

/** Strip the YAML front matter of a SKILL.md; the body is the procedure. */
export function skillBody(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

/** Pure apart from reading the vendored files and templates. */
export function planLens(name: LensName, o: LensOptions = {}): LensPlan {
  const vendor = o.vendorDir ?? VENDOR_DIR;
  const tpl = (f: string) => fs.readFileSync(path.join(o.promptsDir ?? PROMPTS_DIR, f), 'utf8');
  const fixed = loadFixedRules();
  if (name === 'code-review') {
    const skill: Skill = { name: 'ponytail-review', text: skillBody(fs.readFileSync(path.join(vendor, 'ponytail', 'skills', 'ponytail-review', 'SKILL.md'), 'utf8')) };
    const reportFile = 'code-review-report.md';
    const body = renderTemplate(tpl('lens-code-review.md'), { specFile: o.specFile ?? 'spec.md', reportFile });
    return { role: 'lens-code-review', prompt: frame(body, { fixed, person: o.person, projectRules: null, skills: [skill] }), extraReadable: [], reportFile, stage: [] };
  }
  const egmSource = fs.realpathSync(path.join(vendor, 'egm'));
  const egmRoot = path.join(o.workdir ?? '.', EGM_STAGED);
  const ctx = o.context?.length ? o.context.map((c) => `\`${c}\``).join(', ') : 'no additional context';
  const body = renderTemplate(tpl('lens-spec-review.md'), {
    egmRoot, targetFile: o.target ?? 'spec.md', goldfishContext: ctx, step: o.step ?? 'feature_spec', reportDir: 'egm-review',
  });
  return { role: 'lens-spec-review', prompt: frame(body, { fixed, person: o.person, projectRules: null, skills: [] }), extraReadable: [], reportFile: null, stage: [{ from: egmSource, to: egmRoot }] };
}
