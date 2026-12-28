/**
 * Running the dispatcher for a GUI project: gather what it needs, run it confined in an empty scratch folder, check
 * its team.json and store the proposal at <runs root>/project/team.json for the GUI. Nothing is started here.
 */
import { snapshotsRootOf } from './runDir.ts';
import { homeOf } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog } from './catalog.ts';
import { readCriteria } from './criteria.ts';
import { allowedModels, checkTeam, DISPATCH_BUDGET_USD, dispatchPrompt, estimateUsd, TEAM_FILE, workFolderSummary, type Team } from './dispatch.ts';
import { readLedger } from './ledger.ts';
import { inputsDir, readProject } from './projects.ts';
import type { Roles } from './roles.ts';
import type { RunOutcome } from './run.ts';
import { frame, loadFixedRules, loadInstructions } from './context.ts';

/** What the GUI reads: the proposal, or why there is none. */
export interface TeamProposal {
  schema: 1;
  proposedAt: string;
  team: Team | null;
  problems: string[];
  warnings: string[];
  estimate: { typical: number; worst: number } | null;
  /** The request the dispatcher saw (the run is started with the same one). */
  request: string | null;
  costUsd: number;
  recordPath: string | null;
}

export const proposalFile = (runsRoot: string) => path.join(inputsDir(runsRoot), TEAM_FILE);
export const requestFile = (runsRoot: string) => path.join(inputsDir(runsRoot), 'request.md');

export interface DispatchOptions {
  runsRoot: string;
  roles: Roles;
  requestFile: string | null;
  capUsd: number | null;
  model?: string;
  ledgerFile: string;
  now?: () => string;
  /** Runs one confined role (runRole with the adapter and auth filled in). */
  launch(o: { workdir: string; runsRoot: string; runId: string; role: string; promptFile: string; model: string; budgetUsd: number }): Promise<RunOutcome>;
}

export async function dispatchTeam(o: DispatchOptions): Promise<{ ok: boolean; file: string; problems: string[] }> {
  const now = o.now ?? (() => new Date().toISOString());
  const p = readProject(o.runsRoot);
  if (!p) throw new Error(`not a GUI project: ${o.runsRoot}`);
  const catalog = loadCatalog();
  const spec = fs.readFileSync(path.join(inputsDir(o.runsRoot), 'spec.md'), 'utf8');
  const criteria = readCriteria(path.join(inputsDir(o.runsRoot), 'criteria.json'));
  const request = o.requestFile && fs.existsSync(o.requestFile) ? fs.readFileSync(o.requestFile, 'utf8').trim() || null : null;
  const models = allowedModels(o.roles);
  const cap = o.capUsd ?? p.options.maxCostUsd;
  const history = readLedger(o.ledgerFile).filter((e) => e.runId.startsWith(p.name + '-')).reverse();
  const prompt = dispatchPrompt({ catalog, project: { name: p.name, spec, criteria: criteria.items.length, ...workFolderSummary(p.workdir) }, request, history, capUsd: cap, models });

  // An empty folder beside the project's snapshots: the dispatcher reads nothing of the project but this prompt.
  const stamp = now().replace(/[^0-9]/g, '').slice(0, 14);
  const scratch = path.join(snapshotsRootOf(p.runsRoot), `dispatch-${stamp}`);
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const records = path.join(o.runsRoot, 'dispatch');
  fs.mkdirSync(records, { recursive: true });
  const promptFile = path.join(records, `${stamp}.prompt.txt`);
  fs.writeFileSync(promptFile, frame(prompt, { fixed: loadFixedRules(), person: loadInstructions(homeOf(o.runsRoot)), projectRules: null, skills: [] }));

  const out: TeamProposal = { schema: 1, proposedAt: now(), team: null, problems: [], warnings: [], estimate: null, request, costUsd: 0, recordPath: null };
  const res = await o.launch({ workdir: scratch, runsRoot: records, runId: `dispatch-${stamp}`, role: 'dispatch', promptFile, model: o.model ?? o.roles.dispatch?.model ?? o.roles.build.model, budgetUsd: Math.min(DISPATCH_BUDGET_USD, cap) });
  if (res.status === 'preflight-failed') out.problems.push('preflight failed: the dispatcher was not started');
  else {
    out.costUsd = res.record.costUsd ?? 0;
    out.recordPath = path.relative(o.runsRoot, res.recordPath);
    if (res.record.escapes.length || !res.record.secretScan.clean) out.problems.push('the dispatcher run broke the confinement or left a secret behind; its proposal is not used');
    else {
      const f = path.join(scratch, TEAM_FILE);
      let raw: unknown = null;
      try { raw = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { out.problems.push(`team.json was not written or is not JSON: ${(e as Error).message}`); }
      if (raw !== null) {
        const chk = checkTeam(raw, catalog, models, !!request);
        out.team = chk.team; out.problems.push(...chk.problems); out.warnings.push(...chk.warnings);
        if (chk.team) out.estimate = estimateUsd(chk.team, catalog);
        if (out.estimate && out.estimate.typical > cap) out.warnings.push(`目安の費用 $${out.estimate.typical} が上限 $${cap} を超えています`);
      }
    }
  }
  const file = proposalFile(o.runsRoot);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  return { ok: !!out.team && out.problems.length === 0, file, problems: out.problems };
}
