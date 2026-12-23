/**
 * Brings a vendor's note (guidance.ts) up to date: one web reader, confined like the external researcher (no shell, an
 * empty folder, nothing of any project), reads the vendor's official pages and writes a draft. The person approves it.
 */
import { guidanceWork } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { Launch } from './drafts.ts';
import { guidanceText, OFFICIAL, REFRESH_BUDGET_USD, saveDraft } from './guidance.ts';
import type { Vendor } from './models.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';

export async function refreshGuidance(root: string, vendor: Vendor, model: string, launch: Launch, now = new Date().toISOString()): Promise<{ ok: boolean; problems: string[]; costUsd: number }> {
  const id = `${vendor}-${now.replace(/[^0-9]/g, '').slice(0, 14)}`;
  const records = path.join(guidanceWork(root), 'records');
  const workdir = path.join(guidanceWork(root), 'work', id);
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(records, { recursive: true });
  const promptFile = path.join(records, `${id}.prompt.txt`);
  fs.writeFileSync(promptFile, renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'guidance-refresh.md'), 'utf8'), {
    vendor, today: now.slice(0, 10), hosts: OFFICIAL[vendor].join(', '), current: guidanceText(vendor, root).trim(),
  }));
  const res = await launch({ workdir, runsRoot: records, runId: id, role: 'guidance', promptFile, model, budgetUsd: REFRESH_BUDGET_USD, web: true });
  if (res.status === 'preflight-failed') return { ok: false, problems: ['the preflight failed; the reader was not started'], costUsd: 0 };
  const costUsd = res.record.costUsd ?? 0;
  if (res.record.escapes.length || !res.record.secretScan.clean) return { ok: false, problems: ['the reader broke the confinement or left a secret behind; its draft is not used'], costUsd };
  const file = path.join(workdir, 'guidance.md');
  if (!fs.existsSync(file)) return { ok: false, problems: ['guidance.md was not written'], costUsd };
  const problems = saveDraft(root, vendor, fs.readFileSync(file, 'utf8'), res.reportText);
  return { ok: !problems.length, problems, costUsd };
}
