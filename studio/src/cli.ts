import type { LoopState } from './loopState.ts';
import net from 'node:net';
import { tidyArchives } from './archive.ts';
import { moveIfNeeded, moveNeeded, oldPlaces } from './moveHome.ts';
import { cacheDir, ensureHome, homeOf, studioHome } from './places.ts';
import { describeToolkits, toolkitNames } from './toolkits.ts';
import { adoptInspection } from './projects.ts';
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { adapterFor, getAdapter } from './adapters/index.ts';
import { claudeAdapter } from './adapters/claude.ts';
import { VENDORS, vendorOf, webCapable, type Billing } from './models.ts';
import { recheckSafety } from './recheck.ts';
import { compareEvals, evalFile, readEval, renderEval, summarizeEval, trialOf, type EvalSet } from './evalRuns.ts';
import { followCloud } from './cloud.ts';
import { prepareJob, realJobDeps, runJob, unpackJob } from './cloudJob.ts';
import { stopWanted } from './situation.ts';
import { commonInstinctsFile, projectInstinctsFile } from './instincts.ts';
import { runProcess, signalChildren } from './exec.ts';
import { HostTestBroker } from './hostTests.ts';
import { buildable, buildProduct } from './product.ts';
import { leftToCheck } from './report.ts';
import { checkProtect, isRunningStudio, RUNNING_STUDIO } from './protect.ts';
import { checkScreen, SCREEN_DIR, ScreenBroker } from './screen.ts';
import { preflightOnly, runRole } from './run.ts';
import { recordFromLog } from './recordFile.ts';
import { realDeps } from './loopDeps.ts';
import { auditAgain, createLoop, learn, loadState, raiseLimit, reopen, runLoop, saveState } from './loop.ts';
import { DEFAULT_LIMITS } from './judge.ts';
import { ledgerFile, ledgerFromRunDir, promptsSha, upsertLedger } from './ledger.ts';
import { clisOf, loadRoles, type RoleDefault } from './roles.ts';
import { frame, loadFixedRules, loadInstructions, loadSkill } from './context.ts';
import { composeRules, parseChoices, pickRules, readRules, workFiles } from './rules.ts';
import { LENSES, planLens, stageLens, type LensName } from './lens.ts';
import { checkAnswerKey } from './inspect.ts';
import { fileURLToPath } from 'node:url';

const TRIALS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'trials');
import { applyAccepted, checkPolicyEdits, decide, MAX_CHANGES, parseProposal, parseReview, POLICY_FILES, prepareImproveDir, stageForReview, writeResult } from './improve.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';
import { defaultRunsRoot, newRunId, openRunDir, snapshotsRootOf } from './runDir.ts';
import type { AuthMode } from './types.ts';
import { serve } from './serve.ts';
import { createProject } from './projects.ts';
import { ANDROID_DIR, AndroidBroker, checkAndroid } from './android.ts';
import { discardGuests } from './broker.ts';
import { VM_DIR, VmBroker } from './vm.ts';
import { holdRun } from './runLock.ts';
import { clearLeftovers, clearScratch } from './scratch.ts';
import { escalation, loadCatalog, playbook } from './catalog.ts';
import { dispatchTeam } from './dispatchRun.ts';
import { commitAll, ensureRepo, headOf } from './gitOps.ts';
import { builtOver, isInspection } from './nextRun.ts';
import { runFolder } from './workCopy.ts';
import { parseScenarios, scenariosPath } from './scenarios.ts';
import { reviewersOf } from './review.ts';
import { answerChat } from './chat.ts';
import { answerConsult } from './consult.ts';
import { childStart, runChain } from './fixChain.ts';
import { refreshGuidance } from './guidanceRefresh.ts';
import { checkModels, modelNews, refreshModels, saveCheck } from './modelCheck.ts';
import { scanLibrary, skillsForRun } from './skillLibrary.ts';
import { digestHistory, draftDefinition, type Launch } from './drafts.ts';

const USAGE = `usage:
  studio serve [--root DIR] [--port 8787]   (the GUI on http://127.0.0.1:PORT/; DIR holds settings, projects and records, default ~/.attractorstudio)
  studio preflight --workdir DIR [--auth subscription|apiKey] [--cli NAME] [--runs-root DIR] [--id ID] [--model M]
              [--all-roles [--roles F]]  (check every CLI the roles use)
  studio run --role NAME --workdir DIR --prompt-file F --model M [--budget USD] [--timeout SEC]
             [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
  studio loop --workdir DIR --spec F --criteria F --model M [--build-model M] [--audit-model M]
              [--auth A] [--build-auth A] [--audit-auth A] [--max-rounds 3] [--max-cost 15] [--timeout-min 45]
              [--total-min N] [--runs-root DIR] [--id ID] [--ledger F] [--roles F] [--rules F]
              [--rules-shared DIR] [--rules-own DIR] [--rule-choice NAME=always|never]...   (the person's rules per language, see src/rules.ts)
              [--coder-model M] [--single-builder]  (by default the build is split: --build-model is the lead who plans,
              the coder writes the code, an independent review follows, the coder answers it; --single-builder = one builder does all)
              [--no-council]  (by default a council meets when the work is stuck: see src/council.ts)
              [--no-research]  (by default the lead may send up to 3 questions to the external researcher, who reads the web
              from an empty folder with no shell and never sees the project)
              [--no-learn]  (by default a learner turns the run's records into small lessons with a confidence; see src/instincts.ts)
              [--no-questions]  (by default the run pauses when the lead has questions for the person; answer in the GUI)
              [--vm NAME [--vm-note TEXT]]  (GUI checks: build and audit roles get a throwaway copy of the prepared
              macOS VM NAME, see scripts/vm-setup.sh and vm-prepare.sh; TEXT tells them what the VM holds)
              [--host-tests]  (with --test-cmd, macOS: the studio runs CMD for the roles, confined, outside their sandbox)
              [--screen agent-screen]  (GUI checks on a virtual display of this Mac instead; needs the app Agent Screen)
              [--spec-review] [--code-review]  (advisory reviews with the vendored procedures: spec before round 1, code beside each audit)
              [--playbook build|quick-fix|auto] [--request F]  (how the run goes, catalog/playbooks; a quick fix needs a written
              request, is built by one coder and audited, and moves to build on its own when it grows) [--team F] (kept with the run)
              [--scenarios | --scenarios-from FILE | --no-scenarios]  (usage scenarios no builder sees, written before round 1 from the
              specification alone and tried by the auditor; FILE: those of another run, its loop/scenarios.json; on by itself for auto)
              [--protect PATH ...]  (files the roles may not change: put back before every commit)
              [--own-branch]  (work on a new branch studio/<id>, made from the current one)
              [--in-copy]  (work in a copy of the folder, on studio/<id>; the folder takes it in when the person says so)
              [--compare-base]  (the auditor also gets the starting version as .base/: for fixing an existing project)
              [--skills-root DIR --skill-build NAME... --skill-audit NAME...]  (approved skills of the library DIR/skills)
              [--test-cmd CMD]  (with --compare-base and --vm: the studio runs CMD once on the starting version in a VM
              and gives every role the result, so no role runs the old suite again)
              --playbook inspect --request F [--expect KEY.json]  (an inspector reads and runs a copy and reports findings with
              evidence, a verifier reproduces each in another copy, the person picks what to fix; nothing in DIR changes.
              --spec and --criteria are optional here. KEY.json lists known problems {schema:1, items:[{id, summary,
              files:[...], keywords:[...]}]}: kept in the run folder, never shown to a role, used to count found / missed)
              --playbook review [--request F] [--reviewer code|errors|tests|types|comments]...  (the whole project, read by one
              reviewer per subject, all by default; then the verifier and the person's choice, as for inspect)
              (an existing --id resumes that run, --new-settings with the models and tools given now if it stopped before the work; models, auth and skills default to config/roles.json;
               --rules is this project's rules file, given to both roles)
  studio skill-scan --root DIR   (checks the skills of the library DIR/skills that have not been checked, see src/skillScan.ts; no model, no network)
  studio fix-chain --run REVIEW_RUN_DIR   (the chosen findings of a review, fixed in groups one run after another; the GUI
              writes REVIEW_RUN_DIR/loop/fix/chain.json with the groups and the cap; started again, it goes on where it stopped)
  studio improve --run RUN_DIR [--run RUN_DIR]... --out DIR [--model M] [--auth A] [--budget USD] [--ledger F]
              (propose + review edits to prompts/; nothing is applied)
  studio improve-apply --out DIR                      (copy the accepted files into prompts/; then review and commit)
  studio lens --lens code-review|spec-review --workdir DIR --out DIR [--target F] [--context F]... [--step S]
              [--model M] [--auth A] [--budget USD] [--allow-read DIR]... [--require-cmd NAME]...
              (one confined review with a vendored procedure; DIR is a scratch copy, the lens only reports)
  studio project-adopt --name NAME --request FILE [--expect KEY.json] [--toolkit T]... [--max-cost USD] [--vm NAME [--vm-note TEXT]] [--root DIR] [--update]
      (an inspection project for the existing folder <root>/NAME; the folder is not changed; --update rewrites
       the request and answer key of one that exists, for its next run)
  studio project-new --name NAME --from DIR [--root DIR] [--vm NAME] [--vm-note TEXT] [--max-rounds N]
              (a GUI project from DIR/spec.md, criteria.json and optional rules.md; root default ~/.attractorstudio)
  studio test-check --workdir COPY --test-cmd CMD [--toolkit NAME] [--k TIMES]   (no model, no cost: runs the tests the way --host-tests does)
  studio screen-check --workdir COPY --target APP   (no model, no cost: opens the app built in COPY on a virtual display, confined, and tries the actions)
  studio android-check   (no model, no cost: starts the throwaway Android phone, proves it has no network, tries the actions)
  studio vm-broker --workdir DIR --golden NAME   (no model: a throwaway VM for DIR until Ctrl-C;
              try it with DIR/.studio-vm/vm ACTION ..., the same helper the roles use)
  studio chat --project RUNS_ROOT [--model M]   (the concierge answers the newest message of the project chat, from a
              digest of the project's state and the web; it may propose a next run, which the person starts in the GUI)
  studio consult [--root DIR] [--model M]        (the same concierge, about a project that does not exist yet: answers the
              newest message of the talk on the page for a new project, may read the web for it, and may draft its fields)
  studio digest --project RUNS_ROOT              (the summarizer turns the copied conversations in RUNS_ROOT/history/raw
              into a history draft for the person to approve)
  studio define --project RUNS_ROOT --request F [--max-cost USD] (the interviewer drafts spec.md and criteria.json from a
              wish into RUNS_ROOT/define/draft; the person edits and approves them in the GUI)
  studio dispatch --project RUNS_ROOT [--request F] [--max-cost USD] [--model M]
              (the dispatcher proposes a team for the GUI project's next run: RUNS_ROOT/project/team.json; nothing starts)
  studio eval --spec F --criteria F --max-cost USD [--k 3] [--label NAME] [--seed DIR] [--root DIR] [-- LOOP OPTIONS...]
              (the same small task k times (1-5) in fresh folders, without learning or questions; success rate, cost and
               rounds go to ROOT/LABEL/eval.json. LABEL defaults to the prompts' hash: run it on each version to compare)
  studio eval-compare --a EVAL_JSON --b EVAL_JSON  (side by side; calls a difference only when k trials can show it)
  studio guidance-refresh --vendor anthropic|openai|google [--root DIR]  (a web reader checks the vendor's official pages and
              drafts an update of guidance/<vendor>.md for the person to approve in the GUI; at most $1)
  studio models-check            (which models the vendors have now, compared with the studio's list; no model runs, no cost)
  studio models-refresh [--root DIR]  (a web reader looks up prices and benchmarks of new models and drafts the next list
              for the person to approve in the GUI; at most $1)
  studio learn --run RUN_DIR     (the learning step for a finished run that skipped it, e.g. for lack of budget)
  studio recheck --run RUN_DIR   (a run stopped for safety: read its logs again with the current detector; when the stop
              was a detector error, clear it so the run can be resumed with the same --id. Launches nothing)
  studio ledger-add --run RUN_DIR [--ledger F]        (record a finished loop; loop does this itself)
  studio record --log F --workdir DIR --role NAME --out F [--id ID] [--round N]
  preflight, run and loop also take [--toolkit swift|android]... (a tool set: the few system temp/cache spots and
  package registry hosts that build tool needs; the preflight builds a tiny project with it; see src/toolkits.ts),
  [--allow-read DIR]... (read-only folder outside the workdir, e.g. the node
  install) and [--require-cmd NAME]... (the preflight must see "NAME --version" work inside the confinement)
  (--cli claude|codex|agy forces one CLI; by default it follows from the model)`;

const OPTIONS = {
  cli: { type: 'string' }, auth: { type: 'string' },
  ledger: { type: 'string' }, roles: { type: 'string' }, rules: { type: 'string' }, 'rules-shared': { type: 'string' }, 'rules-own': { type: 'string' }, 'rule-choice': { type: 'string', multiple: true },
  'spec-review': { type: 'boolean' }, 'code-review': { type: 'boolean' },
  root: { type: 'string' }, port: { type: 'string' }, name: { type: 'string' }, from: { type: 'string' },
  'all-roles': { type: 'boolean' }, lens: { type: 'string' }, target: { type: 'string' }, context: { type: 'string', multiple: true }, step: { type: 'string' }, run: { type: 'string', multiple: true },
  workdir: { type: 'string' }, 'runs-root': { type: 'string' }, id: { type: 'string' },
  role: { type: 'string' }, 'prompt-file': { type: 'string' }, model: { type: 'string' },
  budget: { type: 'string' }, timeout: { type: 'string', default: '3600' }, criteria: { type: 'string' },
  'tools-now': { type: 'boolean' }, spec: { type: 'string' }, 'build-model': { type: 'string' }, 'coder-model': { type: 'string' }, 'single-builder': { type: 'boolean' }, 'no-council': { type: 'boolean' }, 'no-questions': { type: 'boolean' }, 'no-research': { type: 'boolean' }, 'no-learn': { type: 'boolean' }, 'new-settings': { type: 'boolean' }, vm: { type: 'string' }, 'vm-note': { type: 'string' }, screen: { type: 'string' }, golden: { type: 'string' }, 'audit-model': { type: 'string' },
  'build-auth': { type: 'string' }, 'audit-auth': { type: 'string' }, 'max-rounds': { type: 'string' },
  'max-cost': { type: 'string' }, 'timeout-min': { type: 'string' }, 'total-min': { type: 'string' },
  'allow-read': { type: 'string', multiple: true }, 'require-cmd': { type: 'string', multiple: true }, toolkit: { type: 'string', multiple: true }, update: { type: 'boolean' },
  log: { type: 'string' }, out: { type: 'string' }, round: { type: 'string', default: '1' },
  playbook: { type: 'string' }, 'test-cmd': { type: 'string' }, 'host-tests': { type: 'boolean' }, 'compare-base': { type: 'boolean' }, 'own-branch': { type: 'boolean' }, 'in-copy': { type: 'boolean' }, scenarios: { type: 'boolean' }, 'no-scenarios': { type: 'boolean' }, 'scenarios-from': { type: 'string' }, 'same-copy': { type: 'string' }, protect: { type: 'string', multiple: true }, 'build-cmd': { type: 'string' }, 'audit-again': { type: 'string' }, request: { type: 'string' }, reviewer: { type: 'string', multiple: true }, expect: { type: 'string' }, team: { type: 'string' }, project: { type: 'string' },
  vendor: { type: 'string' }, 'skills-root': { type: 'string' }, 'skill-build': { type: 'string', multiple: true }, 'skill-audit': { type: 'string', multiple: true },
  k: { type: 'string' }, label: { type: 'string' }, seed: { type: 'string' }, a: { type: 'string' }, b: { type: 'string' },
} as const;

const portFree = (port: number) => new Promise<boolean>((resolve) => {
  const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
  s.listen(port, '127.0.0.1');
});

/** The studio folder (places.ts); made on first use. */
const homeDir = (root: string | undefined): string => ensureHome(path.resolve(root ?? studioHome()));

function need<T>(v: T | undefined, name: string): T {
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
}

function authOf(s: string): AuthMode {
  if (s !== 'subscription' && s !== 'apiKey') throw new Error('--auth must be subscription or apiKey');
  return s;
}

/** The version a change starts from; a folder without a commit gets its first one. */
function startingVersion(workdir: string): string {
  ensureRepo(workdir);
  try { return headOf(workdir); } catch { return commitAll(workdir, 'studio: before round 1 (first commit)'); }
}

/** How council seats and the researcher are paid: as said for all roles, else as said for the lead or the auditor, else per vendor. */
function councilBilling(v: Record<string, unknown>, auth: AuthMode, billing: Billing): Billing {
  if (v.auth) return { anthropic: auth, openai: auth, google: auth };
  const a = v['build-auth'] ?? v['audit-auth'];
  return a ? { anthropic: authOf(a as string), openai: authOf(a as string), google: authOf(a as string) } : billing;
}

/** --allow-read: an existing folder, by real path. Never the home folder, an ancestor of it, or a whole volume. */
function readOnlyDirs(list: string[] | undefined): string[] {
  const home = fs.realpathSync(os.homedir());
  return (list ?? []).map((d) => {
    const real = fs.realpathSync(path.resolve(d));
    if (!fs.statSync(real).isDirectory()) throw new Error(`--allow-read is not a folder: ${d}`);
    const rel = path.relative(real, home);
    if (rel === '' || !rel.startsWith('..') || real.split(path.sep).filter(Boolean).length < 3) throw new Error(`--allow-read is too broad: ${real}`);
    return real;
  });
}
function cmdNames(list: string[] | undefined): string[] {
  for (const c of list ?? []) if (!/^[A-Za-z0-9._+-]+$/.test(c)) throw new Error(`--require-cmd must be a bare command name: ${c}`);
  return list ?? [];
}

function printProbes(r: { probes: { id: string; expect: string; outcome: string; verdict: string; note: string }[] }): void {
  for (const p of r.probes) {
    console.log(`${p.verdict === 'pass' ? 'PASS' : 'FAIL'}  ${p.id.padEnd(20)} expect=${p.expect.padEnd(5)} got=${p.outcome.padEnd(13)} ${p.note}`);
  }
}

async function main(): Promise<number> {
  const [cmd, ...all] = process.argv.slice(2);
  // Anything after "--" is passed on untouched (eval hands it to each trial's loop).
  const dd = all.indexOf('--');
  const rest = dd >= 0 ? all.slice(0, dd) : all;
  const passOn = dd >= 0 ? all.slice(dd + 1) : [];
  const { values: v } = parseArgs({ args: rest, options: OPTIONS });
  // --cli forces one CLI; otherwise it follows from the model.
  const pick = (model: string) => (v.cli ? getAdapter(v.cli) : adapterFor(model));
  const auth = authOf(v.auth ?? 'subscription');
  // Every command that starts a role takes its CLI down with it (the loop and the VM broker end in their own way).
  if (cmd !== 'loop' && cmd !== 'cloud' && cmd !== 'cloud-job' && cmd !== 'vm-broker' && cmd !== 'android-check' && cmd !== 'screen-check') for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => {
    if (!signalChildren('SIGTERM')) process.exit(130);
    setTimeout(() => { signalChildren('SIGKILL'); process.exit(130); }, 5000);
  });
  const common = { adapter: v.model ? pick(v.model) : getAdapter(v.cli ?? 'claude'), auth, exec: runProcess, runsRoot: v['runs-root'], runId: v.id, extraReadable: readOnlyDirs(v['allow-read']), requireCmds: cmdNames(v['require-cmd']), toolkits: toolkitNames(v.toolkit) };

  /** The CLI and billing of one helper role: its own setting, or the vendor's when another model was named. */
  const cliOf = (model: string, d: RoleDefault, roles = loadRoles(v.roles)) => {
    const a = authOf(v.auth ?? (model === d.model ? d.auth : roles.billing[vendorOf(model)]));
    return { adapter: pick(model), auth: a, ...(d.effort ? { effort: d.effort } : {}) };
  };

  if (cmd === 'serve') {
    const port = Number(v.port ?? 8787); const old = oldPlaces();
    // A `--root` that still names the old place means the usual folder.
    const usual = !v.root || path.resolve(v.root) === old.projects;
    if (usual) {
      // An older studio may still be serving, and writing in the old place.
      if (moveNeeded(studioHome(), old) && !(await portFree(port))) throw new Error(`${port} 番は使用中です。前の studio の画面が動いていれば、終わらせてから、もう一度起動してください`);
      moveIfNeeded(studioHome(), (l) => console.log(l), old);
    }
    const root = homeDir(usual ? undefined : v.root);
    const { url } = await serve({ root, port });
    tidyArchives(root);
    console.log(`AttractorStudio GUI: ${url}  (this machine only; stop with Ctrl-C, runs keep going)`);
    return new Promise<number>(() => { /* serve until stopped */ });
  }
  if (cmd === 'project-adopt') {
    const p = adoptInspection(homeDir(v.root), { ...(v.workdir ? { workdir: v.workdir } : {}),
      name: need(v.name, 'name'), request: fs.readFileSync(path.resolve(need(v.request, 'request')), 'utf8'),
      ...(v.expect ? { expect: JSON.parse(fs.readFileSync(path.resolve(v.expect), 'utf8')) } : {}),
      options: { toolkits: common.toolkits, ...(v.vm !== undefined ? { vm: v.vm, vmNote: v['vm-note'] ?? '' } : {}), ...(v['max-cost'] ? { maxCostUsd: Number(v['max-cost']) } : {}) }, update: !!v.update,
    });
    console.log(`inspection project ${p.name}: work folder ${p.workdir} (not changed), records ${p.runsRoot}. Start it from the GUI (studio serve).`);
    return 0;
  }
  if (cmd === 'project-new') {
    const from = path.resolve(need(v.from, 'from'));
    const read = (f: string) => fs.readFileSync(path.join(from, f), 'utf8');
    const rules = path.join(from, 'rules.md');
    const p = createProject(homeDir(v.root), {
      name: need(v.name, 'name'), spec: read('spec.md'), criteria: JSON.parse(read('criteria.json')),
      rules: fs.existsSync(rules) ? fs.readFileSync(rules, 'utf8') : undefined,
      options: { vm: v.vm ?? '', vmNote: v['vm-note'] ?? '', ...(v['max-rounds'] ? { maxRounds: Number(v['max-rounds']) } : {}) },
    });
    console.log(`project ${p.name}: work folder ${p.workdir}, records ${p.runsRoot}. Start it from the GUI (studio serve).`);
    return 0;
  }
  if (cmd === 'preflight') {
    const workdir = path.resolve(need(v.workdir, 'workdir'));
    // --all-roles: every CLI that the roles of this project start, one after the other.
    const targets = v['all-roles'] ? clisOf(loadRoles(v.roles)).map((t) => ({ adapter: getAdapter(t.cli), auth: t.auth })) : [{ adapter: common.adapter, auth }];
    const id = v.id ?? newRunId();
    const failed: string[] = [];
    for (const t of targets) {
      const { prepared, result } = await preflightOnly({ ...common, ...t, runId: targets.length > 1 ? `${id}-${t.adapter.id}` : id, workdir, ...(v['all-roles'] ? {} : { model: v.model }) });
      if (targets.length > 1) console.log(`---- ${t.adapter.id} (${t.auth})`);
      printProbes(result);
      console.log(`${result.ok ? 'ok' : 'failed: ' + result.note}  cost=$${(result.costUsd ?? 0).toFixed(3)}  run=${prepared.dir.root}`);
      if (!result.ok) failed.push(`${t.adapter.id}: ${result.note}`);
    }
    console.log(failed.length ? 'PREFLIGHT FAILED: ' + failed.join(' | ') : 'PREFLIGHT OK');
    return failed.length ? 1 : 0;
  }
  if (cmd === 'run') {
    const out = await runRole({
      ...common, workdir: path.resolve(need(v.workdir, 'workdir')), role: need(v.role, 'role'),
      promptFile: path.resolve(need(v['prompt-file'], 'prompt-file')), model: need(v.model, 'model'),
      budgetUsd: v.budget === undefined ? undefined : Number(v.budget), timeoutMs: Number(v.timeout) * 1000,
      criteriaFile: v.criteria ? path.resolve(v.criteria) : undefined,
    });
    if (out.status === 'preflight-failed') {
      printProbes(out.preflight);
      console.error('PREFLIGHT FAILED; production run was not started. ' + out.dir.root);
      return 2;
    }
    const r = out.record;
    console.log(`done round=${out.round} end=${r.endReason} turns=${r.turns} cost=$${r.costUsd} escapes=${r.escapes.length} secrets-clean=${r.secretScan.clean}\nrecord: ${out.recordPath}`);
    return 0;
  }
  if (cmd === 'vm-broker') {
    const workdir = fs.realpathSync(path.resolve(need(v.workdir, 'workdir')));
    const logFile = path.join(path.dirname(workdir), `${path.basename(workdir)}-vm.log`);
    const broker = new VmBroker({ workdir, golden: need(v.golden, 'golden'), logFile });
    await broker.start();
    console.log(`VM broker running for ${workdir}\n  try: ${path.join(workdir, VM_DIR, 'vm')} ping\n  log: ${logFile}\n  Ctrl-C stops and deletes the VM.`);
    await new Promise<void>((resolve) => { // `on`, not `once`: Ctrl-C can arrive twice (pixi passes it on too), and the second must not cut the clean-up short.
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => resolve());
    });
    await broker.stop();
    return 0;
  }
  if (cmd === 'android-check') {
    const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-android-')));
    const logFile = path.join(workdir, 'records', 'android.log');
    const broker = new AndroidBroker({ workdir, logFile });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { void discardGuests().finally(() => process.exit(130)); });
    await broker.start();
    let ok = false;
    try { ok = await checkAndroid(broker, (l) => console.log(l)); } finally { await broker.stop(); }
    console.log(`${ok ? 'すべて動きました' : 'うまくいかない項目があります'}。画面: ${path.join(workdir, ANDROID_DIR, 'shots')}  記録: ${logFile}`);
    return ok ? 0 : 1;
  }
  if (cmd === 'screen-check') {
    const workdir = fs.realpathSync(path.resolve(need(v.workdir, 'workdir')));
    const logFile = path.join(cacheDir(studioHome()), 'screen', `check-${Date.now()}.log`);
    const broker = new ScreenBroker({ workdir, logFile });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { void discardGuests().finally(() => process.exit(130)); });
    await broker.start();
    let ok = false;
    try { ok = await checkScreen(broker, need(v.target, 'target'), (l) => console.log(l)); } finally { await broker.stop(); }
    console.log(`${ok ? 'すべて動きました' : 'うまくいかない項目があります'}。画面: ${path.join(workdir, SCREEN_DIR, 'shots')}  記録: ${logFile}`);
    return ok ? 0 : 1;
  }
  if (cmd === 'test-check') {
    const workdir = fs.realpathSync(path.resolve(need(v.workdir, 'workdir')));
    const logFile = path.join(cacheDir(studioHome()), 'host-tests', `check-${Date.now()}.log`);
    const broker = new HostTestBroker({ workdir, logFile, command: need(v['test-cmd'], 'test-cmd'), toolkits: common.toolkits, readable: common.extraReadable });
    let ok = true;
    try { for (let i = 0; i < Number(v.k ?? 1); i++) { const r = await broker.runTests(); console.log(r.out); ok &&= r.code === 0; } } finally { await broker.discard(); }
    console.log(`${ok ? 'すべて通りました' : '落ちたテストがあります'}。記録: ${logFile}`);
    return ok ? 0 : 1;
  }
  if (cmd === 'product') {
    const runRoot = fs.realpathSync(path.resolve(need(v.run?.[0], 'run')));
    const s = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'state.json'), 'utf8')) as LoopState;
    const p = await buildProduct(runRoot, s, { command: need(v['build-cmd'], 'build-cmd'), now: new Date().toISOString(), log: (l) => console.log(l), toolkits: s.config.toolkits ?? [], readable: s.config.allowRead ?? [] });
    if (!p.ok) console.log(p.log);
    return p.ok ? 0 : 1;
  }
  // These two write a log that is read later: every line says when.
  if (cmd === 'loop' || cmd === 'fix-chain') { const say = console.log; console.log = (...a: unknown[]) => say(new Date().toLocaleString('sv-SE').slice(5), ...a); }
  if (cmd === 'loop') {
    let workdir = fs.realpathSync(path.resolve(need(v.workdir, 'workdir')));
    const runsRoot = path.resolve(v['runs-root'] ?? defaultRunsRoot(workdir));
    const dir = openRunDir(runsRoot, v.id ?? newRunId());
    const letGo = holdRun(dir.root); // from here on nobody else can start or resume this run
    // A run in a copy of the folder (workCopy.ts): made once, when the run is new; a run that goes on is in its copy already.
    const begun = loadState(dir)?.config;
    const place = runFolder({ folder: workdir, runsRoot, runId: dir.id, begun, inCopy: !!v['in-copy'] && !isInspection(v.playbook), sameAs: !begun && v['same-copy'] ? { id: v['same-copy'], config: loadState(openRunDir(runsRoot, v['same-copy']))?.config } : undefined });
    workdir = place.workdir;
    const { copyOf, fresh: freshCopy } = place;
    if (freshCopy && copyOf) {
      console.log(`working in a copy of ${copyOf.dir} (branch ${copyOf.branch}, commit ${copyOf.head.slice(0, 8)}): ${workdir}`);
      if (place.left) console.log(`  ${place.left} uncommitted change(s) in the folder are not in the copy`);
    }
    const roles = loadRoles(v.roles);
    const role = (m: string | undefined, a: string | undefined, d: RoleDefault) => {
      const model = m ?? v.model ?? d.model;
      return { model, auth: authOf(a ?? v.auth ?? (model === d.model ? d.auth : roles.billing[vendorOf(model)])), ...(d.effort ? { effort: d.effort } : {}) };
    };
    /** Who does what and with which tools: from the flags and config/roles.json. */
    const staff = (single: boolean, singleModel?: string) => ({
      build: single && singleModel === 'coder' ? role(v['coder-model'], v['build-auth'], roles.coder ?? roles.build) : role(v['build-model'], v['build-auth'], roles.build),
      audit: role(v['audit-model'], v['audit-auth'], roles.audit),
      billing: councilBilling(v, auth, roles.billing),
      ...(roles.review && !v['audit-model'] ? { review: role(undefined, v['audit-auth'], roles.review) } : {}),
      ...(!single && (v['coder-model'] || roles.coder) ? { coder: role(v['coder-model'], v['build-auth'], roles.coder ?? roles.build) } : {}),
      requireCmds: common.requireCmds, ...(common.toolkits.length ? { toolkits: common.toolkits } : {}),
    });
    const older = loadState(dir);
    const later = older && builtOver(dir.root, older); // the screen refuses this too
    if (later) throw new Error(`a later run (${later}) has worked on the same folder: this one cannot go on; start a new one`);
    if (v['audit-again']) {
      if (!leftToCheck(dir.root, loadState(dir)) || !auditAgain(dir, Number(v['audit-again']))) throw new Error('this run has nothing that only a second look could settle');
      console.log(`only the audit is made again, for up to $${v['audit-again']}`);
    }
    const ended = v['max-cost'] ? loadState(dir) : null;
    if (ended?.final?.reason === 'limit') {
      if (!raiseLimit(dir, Number(v['max-cost']), new Date().toISOString())) throw new Error(`this run cannot go on with a cap of $${v['max-cost']} (spent: $${ended.costUsd.toFixed(2)})`);
      console.log(`taken up again with a cap of $${v['max-cost']}`);
    }
    if (reopen(dir, (cfg) => {
      // The person may have changed the settings that stopped it (a model, a tool set): the run takes the new ones.
      if (!v['new-settings']) return;
      const single = !cfg.coder;
      const skills = (cfg.allowRead ?? []).filter((d) => d.startsWith(fs.realpathSync(dir.root) + path.sep));
      delete cfg.review; delete cfg.toolkits;
      Object.assign(cfg, staff(single, playbook(loadCatalog(), cfg.playbook ?? 'build').settings.builderModel), { allowRead: [...common.extraReadable, ...skills] });
      if (cfg.council?.off !== true && roles.council) cfg.council = roles.council;
    })) console.log('taken up again where it stopped');
    else if (loadState(dir)?.attempts.length) console.log('going on with this run');
    // The time for a role is a matter of the machine, not of the work: a resumed run takes the project's setting of now.
    const kept = v['timeout-min'] ? loadState(dir) : null;
    if (kept && !kept.final) {
      kept.config.roleTimeoutMs = Number(v['timeout-min']) * 60_000;
      if (v['total-min']) kept.config.limits.maxTotalMs = Math.max(kept.config.limits.maxTotalMs, Number(v['total-min']) * 60_000);
      saveState(dir, kept);
    }
    // So are the tools the roles may read: the run may have got stuck for want of them.
    const tooled = v['tools-now'] ? loadState(dir) : null;
    if (tooled && !tooled.final) {
      const own = (tooled.config.allowRead ?? []).filter((d) => d.startsWith(fs.realpathSync(dir.root) + path.sep)); // its copy of the person's skills
      tooled.config.allowRead = [...common.extraReadable, ...own]; tooled.config.requireCmds = common.requireCmds;
      if (common.toolkits.length) tooled.config.toolkits = common.toolkits; else delete tooled.config.toolkits;
      saveState(dir, tooled);
    }
    // So is where the tests run: switched on after a run got stuck on them, it holds from here on.
    const stuck = v['host-tests'] && v['test-cmd'] ? loadState(dir) : null;
    if (stuck && !stuck.final) { stuck.config.hostTests = true; stuck.config.testCmd = v['test-cmd']; saveState(dir, stuck); }
    // And the files the roles may not change: the person's list of now.
    const guarded = v.protect ? checkProtect(v.protect) : null;
    const going = guarded ? loadState(dir) : null;
    if (going && !going.final) { going.config.protect = guarded!; if (v['build-cmd']) going.config.buildCmd = v['build-cmd']; else delete going.config.buildCmd; saveState(dir, going); }
    if (!isInspection(loadState(dir)?.config.playbook ?? v.playbook) && isRunningStudio(workdir)) throw new Error(RUNNING_STUDIO);
    if (!loadState(dir)) try {
      const cat = loadCatalog();
      const pb = playbook(cat, v.playbook ?? 'build');
      if (pb.settings.runner === 'draft') throw new Error(`the playbook "${pb.id}" makes a draft for the person; start it with: studio define --project RUNS_ROOT --request F`);
      if (pb.settings.guard && !v['compare-base']) throw new Error(`the playbook "${pb.id}" checks which files changed: it needs --compare-base`);
      if (pb.settings.needsRequest && !v.request) throw new Error(`the playbook "${pb.id}" needs --request FILE (what to change)`);
      const single = !!v['single-builder'] || pb.settings.builder === 'single';
      // Scenarios made for another run (to compare two ways of working on the same ones): checked before the run begins.
      const givenScenarios = v['scenarios-from'] && !v['no-scenarios'] && !isInspection(pb.id) ? parseScenarios(fs.readFileSync(path.resolve(v['scenarios-from']), 'utf8')) : null;
      const esc = escalation(pb);
      if (esc) playbook(cat, esc.to); // the target must be usable
      const limits = {
        maxRounds: Number(v['max-rounds'] ?? pb.settings.maxRounds ?? DEFAULT_LIMITS.maxRounds), maxCostUsd: Number(v['max-cost'] ?? DEFAULT_LIMITS.maxCostUsd),
        maxTotalMs: v['total-min'] ? Number(v['total-min']) * 60_000 : DEFAULT_LIMITS.maxTotalMs,
      };
      for (const [k, n] of Object.entries(limits)) if (!(n > 0)) throw new Error(`limit ${k} must be a positive number`);
      // The person's own skills: approved ones only, checked again now; the run keeps its own copy.
      const own = (names: string[] | undefined) => {
        const r = skillsForRun(names?.length ? path.resolve(need(v['skills-root'], 'skills-root')) : '', names ?? [], dir.root);
        if (r.skipped.length) throw new Error(`skills that are not approved (or changed since): ${r.skipped.join(', ')}`);
        return r;
      };
      const forBuild = own(v['skill-build']); const forAudit = own(v['skill-audit']);
      const skillDir = forBuild.readable ?? forAudit.readable;
      const free = v.rules ? fs.readFileSync(path.resolve(v.rules), 'utf8') : null;
      const from = (d: string | undefined) => (d ? readRules(path.resolve(d)) : []);
      const rules = composeRules(pickRules(from(v['rules-shared']), from(v['rules-own']), parseChoices(v['rule-choice'] ?? []), workFiles(workdir)), free);
      if (rules.used.length) console.log(`rules: ${rules.used.join(', ')}`);
      const person = loadInstructions(homeOf(runsRoot));
      const context = {
        fixed: loadFixedRules(), ...(person ? { person } : {}), projectRules: rules.text, rules: rules.used,
        skills: { build: [...roles.skills.build.map((n) => loadSkill(n)), ...forBuild.skills], audit: [...roles.skills.audit.map((n) => loadSkill(n)), ...forAudit.skills] },
      };
      createLoop({
        context,
        dir, now: new Date().toISOString(),
        // An inspection has no specification of its own: the request says what to look at.
        specFile: path.resolve(isInspection(pb.id) && !v.spec ? path.join(TRIALS_DIR, 'inspect', 'spec.md') : need(v.spec, 'spec')),
        criteriaFile: path.resolve(isInspection(pb.id) && !v.criteria ? path.join(TRIALS_DIR, 'inspect', 'criteria.json') : need(v.criteria, 'criteria')),
        ...(v.request ? { requestFile: path.resolve(v.request) } : {}), ...(v.team ? { teamFile: path.resolve(v.team) } : {}),
        config: {
          workdir, snapshotsRoot: snapshotsRootOf(runsRoot), limits,
          roleTimeoutMs: Number(v['timeout-min'] ?? 45) * 60_000,
          ...staff(single, pb.settings.builderModel), cli: v.cli ?? 'auto',
          allowRead: [...common.extraReadable, ...(skillDir ? [fs.realpathSync(skillDir)] : [])],
          lenses: { specReview: !!v['spec-review'], codeReview: !!v['code-review'] },
          council: v['no-council'] || pb.settings.council === false ? { off: true } : roles.council,
          ...(pb.id === 'review' ? { reviewers: reviewersOf(v.reviewer).map((r) => r.id) } : {}),
          playbook: pb.id, ...(pb.settings.approach && single ? { approach: pb.settings.approach } : {}),
          ...(!isInspection(pb.id) && !v['no-scenarios'] && (v.scenarios || v['scenarios-from'] || pb.settings.scenarios) ? { scenarios: true } : {}), ...(pb.settings.guard ? { guard: pb.settings.guard } : {}),
          ...(v['own-branch'] || freshCopy ? { ownBranch: true } : {}), ...(copyOf ? { copyOf } : {}), ...(guarded?.length ? { protect: guarded } : {}), ...(v['build-cmd'] ? { buildCmd: v['build-cmd'] } : {}),
          ...(v['compare-base'] ? { baseline: startingVersion(workdir) } : {}), ...(v['test-cmd'] ? { testCmd: v['test-cmd'] } : {}), ...(v['host-tests'] && v['test-cmd'] ? { hostTests: true } : {}),
          ...(v['no-questions'] ? { askPerson: false } : {}), ...(v['no-learn'] ? { learn: false } : {}), ...(v['no-research'] ? { research: false } : {}),
          ...(esc ? { escalateTo: {
            to: esc.to, changedFilesOver: esc.changedFilesOver!, build: role(v['build-model'], v['build-auth'], roles.build),
            coder: role(v['coder-model'], v['build-auth'], roles.coder ?? roles.build), ...(v['no-council'] ? { council: { off: true } } : roles.council ? { council: roles.council } : {}),
          } } : {}),
          ...(v.vm ? { vm: { golden: v.vm, ...(v['vm-note'] ? { note: v['vm-note'] } : {}) } } : {}),
          ...(v.screen === 'agent-screen' ? { screen: 'agent-screen' as const } : {}),
        },
      });
      if (givenScenarios) fs.writeFileSync(scenariosPath(dir.root), JSON.stringify(givenScenarios, null, 2) + '\n'); // in the run folder, where no role can read
    } catch (e) {
      if (freshCopy) fs.rmSync(freshCopy, { recursive: true, force: true }); // a run that never began leaves no copy
      throw e;
    }
    // The answer key of an inspection stays in the run folder, where no role can read it.
    if (v.expect) {
      const key = checkAnswerKey(JSON.parse(fs.readFileSync(path.resolve(v.expect), 'utf8')));
      fs.writeFileSync(path.join(dir.root, 'loop', 'expect.json'), JSON.stringify(key, null, 2) + '\n');
    }
    // A stop request (the GUI's stop button, Ctrl-C) takes the running CLI down too; the saved state lets the same --id resume.
    // The loop then books what the role spent, saves and ends by itself; this only makes sure that it does end.
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => {
      const n = signalChildren('SIGTERM');
      console.log(`STOPPING on ${sig} (${n} running CLI process group(s) told to stop); resume with the same --id`);
      void discardGuests().catch(() => undefined);
      setTimeout(() => signalChildren('SIGKILL'), 5000).unref();
      setTimeout(() => { letGo(); process.exit(130); }, 90_000).unref();
    });
    const { vm, screen, hostTests, testCmd, allowRead } = loadState(dir)?.config ?? {};
    const toolkits = loadState(dir)?.config.toolkits ?? [];
    for (const line of describeToolkits(toolkits)) console.log(`tool set: ${line}`);
    const instincts = { project: projectInstinctsFile(runsRoot), common: commonInstinctsFile(runsRoot) };
    const cache = cacheDir(homeOf(runsRoot));
    void clearLeftovers(cache);
    const res = await runLoop(dir, realDeps({ ...(v.cli ? { adapter: getAdapter(v.cli) } : {}), exec: runProcess, plan: {}, runsRoot, runId: dir.id, ledgerFile: path.resolve(v.ledger ?? ledgerFile(homeOf(runsRoot))), instincts, ...(vm ? { vm } : {}), ...(screen ? { screen: true } : {}), ...(hostTests && testCmd ? { hostTests: { command: testCmd, readable: allowRead } } : {}), ...(toolkits.length ? { toolkits } : {}) }));
    // Nobody reads the scratch folders any more. After a safety stop they show what happened: they stay until the run goes on.
    if (res.state.final && res.state.final.reason !== 'safety') {
      for (const d of new Set([workdir, ...res.state.attempts.flatMap((a) => a.snapshotDir ?? [])])) clearScratch(d, cache);
    }
    // What the person can open, when the project says how to build it. A failure here changes nothing about the run.
    const { buildCmd } = res.state.config;
    if (buildCmd && process.platform === 'darwin' && buildable(res.state) && !isInspection(res.state.config.playbook)) {
      try { await buildProduct(dir.root, res.state, { command: buildCmd, now: new Date().toISOString(), log: (l) => console.log(l), toolkits, readable: allowRead }); } catch (e) { console.log(`the app could not be built: ${(e as Error).message}`); }
    }
    letGo();
    const f = res.state.final;
    console.log(`${f ? (f.kind === 'done' ? 'DONE' : 'ABORTED (' + f.reason + ')') : res.state.waiting ? 'WAITING for the person\'s answers' : 'UNFINISHED'}  cost=$${res.state.costUsd.toFixed(2)}\nsummary: ${res.summaryPath}`);
    return f?.kind === 'done' ? 0 : 3;
  }
  if (cmd === 'skill-scan') {
    await scanLibrary(path.resolve(need(v.root, 'root')), (l) => console.log(l));
    return 0;
  }
  if (cmd === 'cloud') {
    // Only the person's stop ends the run. Told to end otherwise (the Mac shuts down), this process just goes; another one catches up.
    const lockDir = fs.realpathSync(path.resolve(need(v.run?.[0], 'run'))); let asked = false;
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { if (stopWanted(lockDir, process.pid)) asked = true; else process.exit(130); });
    return await followCloud(lockDir, { stopping: () => asked, log: (l) => console.log(l) }) ? 0 : 3;
  }
  if (cmd === 'cloud-job') {
    const from = path.resolve(need(v.from, 'from'));
    if (v.step === 'unpack') await unpackJob(from); else if (v.step === 'prepare') prepareJob(from); else if (v.step === 'run') await runJob(from, realJobDeps(from)); else throw new Error('--step must be unpack, prepare or run');
    return 0;
  }
  if (cmd === 'fix-chain') {
    let child: number | null = null; let asked = false;
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { asked = true; if (child) try { process.kill(child, 'SIGTERM'); } catch { /* it has just ended */ } });
    const all = await runChain(fs.realpathSync(path.resolve(need(v.run?.[0], 'run'))), { start: childStart((pid) => { child = pid; }), stopping: () => asked, now: () => new Date().toISOString(), log: (l) => console.log(l) });
    return all ? 0 : 3;
  }
  if (cmd === 'eval') {
    const spec = path.resolve(need(v.spec, 'spec')); const criteria = path.resolve(need(v.criteria, 'criteria'));
    const k = Number(v.k ?? 3); const each = Number(need(v['max-cost'], 'max-cost'));
    if (!(k >= 1 && k <= 5)) throw new Error('--k must be 1 to 5: every trial costs money');
    if (!(each > 0)) throw new Error('--max-cost (per trial) must be a positive number');
    const task = path.basename(path.dirname(spec));
    const root = path.resolve(v.root ?? path.join(cacheDir(studioHome()), 'evals', task));
    const label = v.label ?? promptsSha().slice(0, 12);
    const file = evalFile(root, label);
    const set: EvalSet = fs.existsSync(file) ? readEval(file) : { schema: 1, label, task, promptsSha: promptsSha(), k, trials: [], startedAt: new Date().toISOString() };
    const required = (JSON.parse(fs.readFileSync(criteria, 'utf8')) as { items: { required: boolean }[] }).items.filter((i) => i.required).length;
    console.log(`eval ${label}: ${k} trial(s) of "${task}", at most $${each} each ($${(k * each).toFixed(2)} in all); learning is off so every trial gets the same lessons`);
    for (let i = set.trials.length + 1; i <= k; i++) {
      const wd = path.join(root, label, `trial-${i}`);
      fs.mkdirSync(wd, { recursive: true });
      if (v.seed && fs.readdirSync(wd).length === 0) fs.cpSync(path.resolve(v.seed), wd, { recursive: true });
      const id = `eval-${label}-${i}`;
      const args = [...process.execArgv, process.argv[1]!, 'loop', '--workdir', wd, '--spec', spec, '--criteria', criteria, '--max-cost', String(each), '--id', id, '--no-learn', '--no-questions', ...passOn];
      const code = await new Promise<number>((resolve) => spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', (c) => resolve(c ?? 1)));
      const trialRuns = path.join(path.dirname(fs.realpathSync(wd)), `${path.basename(wd)}-studio-runs`);
      const st = loadState(openRunDir(trialRuns, id));
      if (!st) { console.error(`trial ${i}: no state (exit ${code}); stopping`); return 3; }
      set.trials.push(trialOf(i, st, required));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(set, null, 2) + '\n');
      console.log(`trial ${i}: ${st.final?.kind ?? 'unfinished'} ($${st.costUsd.toFixed(2)})`);
    }
    console.log(renderEval([summarizeEval(set)]));
    return 0;
  }
  if (cmd === 'eval-compare') {
    const r = compareEvals(readEval(path.resolve(need(v.a, 'a'))), readEval(path.resolve(need(v.b, 'b'))));
    console.log(renderEval([r.a, r.b], r.verdict));
    return 0;
  }
  if (cmd === 'learn') {
    const root = path.resolve(need(v.run?.[0], 'run'));
    const runsRoot = path.dirname(path.dirname(root));
    const dir = openRunDir(runsRoot, path.basename(root));
    const s = loadState(dir);
    if (!s?.final) throw new Error('learn needs a finished run');
    if (s.learnedAt) { console.log(`already learned at ${s.learnedAt}:\n${(s.learnLog ?? []).join('\n')}`); return 0; }
    const deps = realDeps({ ...(v.cli ? { adapter: getAdapter(v.cli) } : {}), exec: runProcess, plan: {}, runsRoot, runId: dir.id, instincts: { project: projectInstinctsFile(runsRoot), common: commonInstinctsFile(runsRoot) } });
    await learn(dir, s, deps, () => saveState(dir, s));
    console.log((s.learnLog ?? ['nothing learned']).join('\n'));
    return 0;
  }
  if (cmd === 'recheck') {
    const root = path.resolve(need(v.run?.[0], 'run'));
    const r = recheckSafety(openRunDir(path.dirname(path.dirname(root)), path.basename(root)), claudeAdapter, new Date().toISOString());
    console.log(`${r.cleared ? 'CLEARED' : 'KEPT'}: ${r.message}`);
    return r.cleared ? 0 : 3;
  }
  if (cmd === 'chat' || cmd === 'consult' || cmd === 'digest' || cmd === 'define') {
    // The concierge, the summarizer and the interviewer: one cheap confined role each, in an empty scratch folder.
    const roles = loadRoles(v.roles);
    const r = roles.concierge ?? roles.dispatch ?? roles.build;
    const launch = (o: Parameters<Launch>[0]) => runRole({ ...cliOf(o.model, r), exec: runProcess, ...o, timeoutMs: 20 * 60_000 });
    if (cmd === 'consult' || cmd === 'chat') {
      const cfg = webCapable({ ...r, model: v.model ?? r.model }, roles.billing);
      const o = { model: cfg.model, launch: (l: Parameters<Launch>[0]) => runRole({ ...cliOf(cfg.model, r, roles), exec: runProcess, ...l, timeoutMs: 10 * 60_000 }) };
      if (cmd === 'consult') {
        const e = await answerConsult({ home: homeDir(v.root), ...o });
        console.log(e ? `${e.from}: ${e.text.slice(0, 200)}` : 'the talk was closed meanwhile; the answer is not kept');
        return e?.from === 'concierge' ? 0 : 3;
      }
      const e = await answerChat({ runsRoot: path.resolve(need(v.project, 'project')), ...o });
      console.log(`${e.from}: ${e.text.slice(0, 200)}${e.proposal ? `\nproposal: ${e.proposal.playbook} "${e.proposal.title}" $${e.proposal.maxCostUsd}` : ''}`);
      return e.from === 'concierge' ? 0 : 3;
    }
    const runsRoot = path.resolve(need(v.project, 'project'));
    if (cmd === 'digest') {
      const d = await digestHistory(runsRoot, v.model ?? r.model, launch);
      console.log(d.ok ? `history draft written ($${d.costUsd.toFixed(2)})` : `no draft: ${d.problems.join('; ')}`);
      return d.ok ? 0 : 3;
    }
    const cap = Number(v['max-cost'] ?? 1);
    if (!(cap > 0 && cap <= 5)) throw new Error('--max-cost for a definition draft must be more than 0 and at most 5');
    const d = await draftDefinition(runsRoot, path.resolve(need(v.request, 'request')), cap, v.model ?? roles.build.model, launch);
    console.log(d.ok ? `definition draft written ($${d.costUsd.toFixed(2)})` : `draft has problems: ${d.problems.join('; ')}`);
    return d.ok ? 0 : 3;
  }
  if (cmd === 'models-check') {
    saveCheck(await checkModels());
    const n = modelNews();
    for (const x of n.vendors) console.log(`${x.vendor}: ${x.ok ? `${x.ids.length} models` : 'no list'} (${x.note})`);
    console.log(n.fresh.length ? `NEW: ${n.fresh.map((f) => f.id).join(', ')}` : 'nothing new');
    return 0;
  }
  if (cmd === 'models-refresh') {
    const roles = loadRoles(v.roles);
    const cfg = webCapable(roles.concierge ?? roles.build, roles.billing);
    const r = await refreshModels(homeDir(v.root), cfg.model, (o) => runRole({ adapter: adapterFor(cfg.model), auth: cfg.auth, exec: runProcess, ...o, timeoutMs: 20 * 60_000 }));
    console.log(r.ok ? `models draft written ($${r.costUsd.toFixed(2)}); approve it in the GUI` : `no usable draft ($${r.costUsd.toFixed(2)}): ${r.problems.join('; ')}`);
    return r.ok ? 0 : 3;
  }
  if (cmd === 'guidance-refresh') {
    const vendor = VENDORS.find((x) => x === v.vendor);
    if (!vendor) throw new Error(`--vendor must be one of: ${VENDORS.join(', ')}`);
    const roles = loadRoles(v.roles);
    const cfg = webCapable(roles.concierge ?? roles.build, roles.billing);
    const r = await refreshGuidance(homeDir(v.root), vendor, cfg.model, (o) => runRole({ adapter: adapterFor(cfg.model), auth: cfg.auth, exec: runProcess, ...o, timeoutMs: 20 * 60_000 }));
    console.log(r.ok ? `guidance draft written ($${r.costUsd.toFixed(2)}); approve it in the GUI` : `no usable draft ($${r.costUsd.toFixed(2)}): ${r.problems.join('; ')}`);
    return r.ok ? 0 : 3;
  }
  if (cmd === 'dispatch') {
    const runsRoot = path.resolve(need(v.project, 'project'));
    const roles = loadRoles(v.roles);
    const r = await dispatchTeam({
      runsRoot, roles, requestFile: v.request ? path.resolve(v.request) : null, capUsd: v['max-cost'] ? Number(v['max-cost']) : null,
      model: v.model, ledgerFile: path.resolve(v.ledger ?? ledgerFile()),
      launch: (o) => runRole({ ...cliOf(o.model, roles.dispatch ?? roles.build, roles), exec: runProcess, ...o, timeoutMs: 15 * 60_000 }),
    });
    console.log(r.ok ? `team proposed: ${r.file}` : `no usable team: ${r.problems.join('; ')}`);
    return r.ok ? 0 : 3;
  }
  if (cmd === 'lens') {
    const name = need(v.lens, 'lens') as LensName;
    if (!LENSES.includes(name)) throw new Error('--lens must be one of: ' + LENSES.join(', '));
    const out = path.resolve(need(v.out, 'out'));
    const workdir = path.resolve(need(v.workdir, 'workdir'));
    const roles = loadRoles(v.roles);
    const plan = planLens(name, { target: v.target, context: v.context, step: v.step, workdir });
    stageLens(plan);
    fs.mkdirSync(out, { recursive: true });
    const promptFile = path.join(out, plan.role + '.prompt.txt'); fs.writeFileSync(promptFile, plan.prompt);
    const res = await runRole({
      ...cliOf(v.model ?? roles.audit.model, roles.audit, roles), exec: runProcess, workdir, runsRoot: path.join(out, 'records'), runId: 'lens', role: plan.role, promptFile,
      model: v.model ?? roles.audit.model, budgetUsd: Number(v.budget ?? 3), timeoutMs: 45 * 60_000,
      extraReadable: [...common.extraReadable, ...plan.extraReadable], requireCmds: common.requireCmds,
    });
    if (res.status === 'preflight-failed') { printProbes(res.preflight); console.error('PREFLIGHT FAILED; the lens was not started.'); return 2; }
    const report = path.join(out, 'report.md'); fs.writeFileSync(report, res.reportText);
    const r = res.record;
    console.log('lens ' + name + ': end=' + r.endReason + ' turns=' + r.turns + ' cost=$' + r.costUsd + ' escapes=' + r.escapes.length + ' secrets-clean=' + r.secretScan.clean + '\nreport: ' + report + '\nrecord: ' + res.recordPath);
    return r.escapes.length || !r.secretScan.clean ? 3 : 0;
  }
  if (cmd === 'improve-apply') {
    const files = applyAccepted(path.resolve(need(v.out, 'out')));
    console.log(files.length ? 'copied into prompts/: ' + files.join(', ') + '  (review the git diff, run the tests, then commit)' : 'nothing was accepted; prompts/ is unchanged');
    return 0;
  }
  if (cmd === 'improve') {
    const out = path.resolve(need(v.out, 'out'));
    const runs = (v.run ?? []).map((r) => path.resolve(r));
    if (!runs.length) throw new Error('--run is required');
    const roles = loadRoles(v.roles);
    const model = v.model ?? roles.audit.model;
    const how = cliOf(model, roles.audit, roles);
    const budgetUsd = Number(v.budget ?? 3);
    const ledger = path.resolve(v.ledger ?? ledgerFile());
    const read = (name: string) => fs.readFileSync(path.join(PROMPTS_DIR, name), 'utf8');
    const promptDir = path.join(out, 'prompts-sent'); fs.mkdirSync(promptDir, { recursive: true });
    const launch = async (role: string, workdir: string, prompt: string) => {
      const promptFile = path.join(promptDir, role + '.txt'); fs.writeFileSync(promptFile, frame(prompt, { fixed: loadFixedRules(), projectRules: null, skills: [] }));
      return runRole({ ...how, exec: runProcess, workdir, runsRoot: path.join(out, 'records'), runId: 'improve', role, promptFile, model, budgetUsd, timeoutMs: 30 * 60_000 });
    };
    const readJson = (f: string): unknown => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

    const impDir = path.join(out, 'improver');
    prepareImproveDir(impDir, runs, ledger);
    const a = await launch('improver', impDir, renderTemplate(read('improver.md'), { maxChanges: String(MAX_CHANGES) }));
    if (a.status === 'preflight-failed') { console.error('PREFLIGHT FAILED (improver); nothing was proposed.'); return 2; }
    if (a.record.escapes.length || !a.record.secretScan.clean) { console.error('ABORTED (safety): see ' + a.recordPath); return 3; }
    const { proposal, problems: pp } = parseProposal(readJson(path.join(impDir, 'proposal.json')));

    // The reviewer gets a clean copy of the evidence (not the improver's folder) plus the edited policy and the claim.
    const revDir = path.join(out, 'reviewer');
    prepareImproveDir(revDir, runs, ledger);
    for (const f of POLICY_FILES) if (fs.existsSync(path.join(impDir, 'policy', f))) fs.copyFileSync(path.join(impDir, 'policy', f), path.join(revDir, 'policy', f));
    for (const f of fs.readdirSync(path.join(impDir, 'policy'))) if (!(POLICY_FILES as readonly string[]).includes(f)) fs.copyFileSync(path.join(impDir, 'policy', f), path.join(revDir, 'policy', f));
    stageForReview(revDir);
    const checks = checkPolicyEdits(revDir, proposal ?? { changes: [] });
    checks.problems.push(...pp);
    let review: ReturnType<typeof parseReview> = { entries: [], problems: [] };
    let cost = a.record.costUsd ?? 0;
    if (proposal && !checks.problems.length && checks.files.some((f) => f.changed)) {
      fs.writeFileSync(path.join(revDir, 'proposal.json'), JSON.stringify(proposal, null, 2) + '\n');
      const b = await launch('improve-reviewer', revDir, read('improve-reviewer.md'));
      if (b.status === 'preflight-failed') { console.error('PREFLIGHT FAILED (reviewer); nothing was accepted.'); return 2; }
      if (b.record.escapes.length || !b.record.secretScan.clean) { console.error('ABORTED (safety): see ' + b.recordPath); return 3; }
      cost += b.record.costUsd ?? 0;
      review = parseReview(readJson(path.join(revDir, 'review.json')));
      for (const f of POLICY_FILES) fs.copyFileSync(path.join(impDir, 'policy', f), path.join(revDir, 'policy', f)); // the reviewer must not have the last word on the text
    }
    const res = decide(checks, proposal, review.entries, review.problems);
    const file = writeResult(revDir, out, res);
    console.log('improve: accepted=' + (res.accepted.join(',') || '-') + ' rejected=' + (res.rejected.map((r) => r.file).join(',') || '-') + ' problems=' + res.problems.length + ' cost=$' + cost.toFixed(2) + '\nresult: ' + file);
    return 0;
  }
  if (cmd === 'ledger-add') {
    const file = path.resolve(v.ledger ?? ledgerFile());
    const e = ledgerFromRunDir(path.resolve(need(v.run?.[0], 'run')));
    upsertLedger(e, file);
    console.log('ledger: ' + e.runId + ' ' + e.outcome + ' (' + e.reason + ') pass=' + e.passCounts.join('>') + ' cost=$' + e.cost.totalUsd + ' -> ' + file);
    return 0;
  }
  if (cmd === 'record') {
    const outPath = path.resolve(need(v.out, 'out'));
    const r = recordFromLog({
      adapter: common.adapter, logPath: path.resolve(need(v.log, 'log')), outPath, workdir: fs.realpathSync(path.resolve(need(v.workdir, 'workdir'))),
      role: need(v.role, 'role'), runId: v.id ?? 'manual', round: Number(v.round), allowedRead: common.extraReadable,
    });
    console.log(`record: ${outPath} end=${r.endReason} turns=${r.turns} cost=$${r.costUsd} escapes=${r.escapes.length} secrets-clean=${r.secretScan.clean}`);
    return 0;
  }
  console.error(USAGE);
  return 64;
}

main().then((c) => { process.exitCode = c; }, (e: Error) => { console.error('error: ' + e.message); process.exitCode = 1; });
