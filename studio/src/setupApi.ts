/**
 * The GUI's settings for the whole studio (not one project): the AI CLIs and their billing, which model does what,
 * the vendors' working notes, and the skill library. serve.ts mounts these beside the project API.
 */
import { cloudProblems, cloudRepo, connectCloud, repoPage } from './cloud.ts';
import { cacheDir, guidanceWork } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allStatus, cliStatus, loginCommand, storeKey, type CliStatus } from './accounts.ts';
import { loadCatalog } from './catalog.ts';
import { ENVIRONMENT_NOTE, FIXED_RULES_JA, loadFixedRules, loadInstructions, PROGRESS_NOTE, saveInstructions } from './context.ts';
import { probeJa } from './explain.ts';
import { PROMPTS_DIR, promptSummary } from './prompts.ts';
import { keepPct, saveKeepPct } from './planGate.ts';
import { refreshPlan, saveBalance, usageOf, type Asker } from './usage.ts';
import { findBin, olderThan } from './bins.ts';
import { decideDraft, guidanceViews, REFRESH_BUDGET_USD } from './guidance.ts';
import { catalogDraft, decideCatalog, ignoreModels, modelNews, offeredBy, REFRESH_BUDGET_USD as MODELS_BUDGET_USD } from './modelCheck.ts';
import { CLI_IDS, cliFor, effortsOf, modelCatalog, modelInfo, VENDORS, type Vendor } from './models.ts';
import { clisOf, councilModels, listPresets, removePreset, ROLE_KEYS, rolesArgs, rolesFile, rolesFor, savePreset, saveRoles, type Roles, type RolesChoice } from './roles.ts';
import type { ScriptSpawner } from './serve.ts';
import { aloneBecause, approveMany, approveSkill, fetchSkills, importMany, importSkill, refound, listSkills, localSkills, removeSkill, skillFile, writeSkill } from './skillLibrary.ts';
import { scannerDir, scannerReady, strong } from './skillScan.ts';
import { inputsDir, listProjects, readProject, tail, updateOptions, type GuiRun, type Project } from './projects.ts';
import { composeRules, freeRulesFile, libraryRules, localRules, ownLibraryDir, ownRulesDir, pickRules, readLocalRule, readRules, removeRule, ruleNotes, saveRule, sharedRulesDir, workFiles, type Rule } from './rules.ts';

export interface SetupContext {
  root: string;
  alive: (gui: string) => boolean;
  spawnTracked: (gui: string, args: string[], log: string, fresh?: boolean) => GuiRun;
  scriptSpawner: ScriptSpawner;
  runsRootOf: (project: unknown) => string;
  fail: (code: number, message: string) => Error;
  /** Test seam: asking the real CLIs is slow and depends on the machine. */
  status?: () => Promise<CliStatus[]>;
  askUsage?: Asker;
}
const SCRIPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
type Handler = (q: URLSearchParams, body: any) => unknown | Promise<unknown>;

const shellWord = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function setupApi(c: SetupContext): Record<string, Handler> {
  const { root } = c;
  const aiDir = (cli: string) => path.join(cacheDir(root), 'checks', cli);
  const cliId = (v: unknown) => { const id = CLI_IDS.find((x) => x === v); if (!id) throw c.fail(400, 'その CLI は知りません'); return id; };
  const vendorId = (v: unknown): Vendor => { const id = VENDORS.find((x) => x === v); if (!id) throw c.fail(400, 'その会社は知りません'); return id; };
  /** A refusal the person can act on, not a server error. */
  const told = async <T>(f: () => T | Promise<T>): Promise<T> => { try { return await f(); } catch (e) { throw c.fail(400, (e as Error).message); } };

  const projectOf = (name: unknown): Project => { const p = readProject(c.runsRootOf(name)); if (!p) throw c.fail(400, 'コマンドで始めたプロジェクトのルールは、ここでは変えられません'); return p; };
  const rulesDirOf = (b: any) => (b?.library === true ? ownLibraryDir(root) : b?.project ? ownRulesDir(projectOf(b.project).runsRoot) : sharedRulesDir(root));
  const ruleView = (r: Rule) => ({ name: r.name, description: r.description, globs: r.globs, sources: r.sources, body: r.body, text: r.text, notes: ruleNotes(r) });

  const choiceOf = (r: Roles) => ({ billing: r.billing, council: r.council ?? null, models: Object.fromEntries(ROLE_KEYS.map((k) => [k, r[k]?.model ?? ''])), efforts: Object.fromEntries(ROLE_KEYS.map((k) => [k, r[k]?.effort ?? ''])) });
  const usersOf = (preset: string) => listProjects(root).filter((p) => p.project?.options.preset === preset).map((p) => p.project!.title ?? p.name);

  /**
   * Asking the CLIs takes seconds (each is started three times). What was known is shown at once and asked again behind it,
   * but only while everything was in order: someone who has just signed in or installed one must see it.
   */
  let known: { at: number; clis: CliStatus[] } | null = null;
  const cliStates = async (): Promise<CliStatus[]> => {
    if (c.status) return c.status();
    const ask = async () => { const clis = await allStatus(); known = { at: Date.now(), clis }; return clis; };
    const signing = CLI_IDS.some((x) => c.alive(loginGui(x)));
    if (!known || signing || Date.now() - known.at > 30 * 60_000 || known.clis.some((s) => s.signedIn === false || s.bin !== findBin(s.cli))) return ask();
    const { at, clis } = known;
    if (Date.now() - at > 60_000) void ask().catch(() => { /* asked again with the next page */ });
    return clis;
  };

  /** The last confinement check of one CLI with one billing. */
  const check = (cli: string, auth: string) => {
    const gui = path.join(aiDir(cli), `${auth}.gui.json`); const log = path.join(aiDir(cli), `${auth}.log`);
    const running = c.alive(gui);
    const text = fs.existsSync(log) ? tail(log, 60) : null;
    return {
      running, log: text, ok: running || !text ? null : /^PREFLIGHT OK$/m.test(text), at: text ? fs.statSync(log).mtimeMs : null,
      failed: (text ?? '').split('\n').filter((l) => l.startsWith('FAIL')).map((l) => { const id = l.split(/\s+/)[1] ?? ''; return { id, ja: probeJa(id) }; }),
    };
  };
  const loginLog = (cli: string) => path.join(aiDir(cli), 'login.log');
  const loginGui = (cli: string) => path.join(aiDir(cli), 'login.gui.json');
  const modelsGui = path.join(cacheDir(root), 'models', 'check.gui.json'); const modelsLog = path.join(cacheDir(root), 'models', 'check.log');
  const refreshGui = path.join(cacheDir(root), 'models', 'refresh.gui.json'); const refreshLog = path.join(cacheDir(root), 'models', 'refresh.log');
  const startedAt = (gui: string): number => { try { return Date.parse((JSON.parse(fs.readFileSync(gui, 'utf8')) as GuiRun).startedAt); } catch { return 0; } };
  const fetchedFile = path.join(cacheDir(root), 'skill-fetch.json');

  /** After the library changed: what GitHub gave is compared with it again, without fetching. */
  const recompare = () => {
    if (!fs.existsSync(fetchedFile)) return;
    const r = JSON.parse(fs.readFileSync(fetchedFile, 'utf8')) as { found: Parameters<typeof refound>[1] };
    fs.writeFileSync(fetchedFile, JSON.stringify({ ...r, found: refound(root, r.found) }, null, 2) + '\n');
  };
  const scanGui = path.join(cacheDir(root), 'skill-scan', 'gui.json'); const scanLog = path.join(cacheDir(root), 'skill-scan', 'scan.log');
  const toolGui = path.join(cacheDir(root), 'skill-scan', 'install.gui.json'); const toolLog = path.join(cacheDir(root), 'skill-scan', 'install.log');
  /** Starts the automatic check when the tool is there and something has not been checked. */
  const scanNew = (again = false) => {
    if (!scannerReady() || c.alive(scanGui) || !listSkills(root).some((s) => !s.scan || (again && s.scan.error))) return;
    c.spawnTracked(scanGui, ['skill-scan', '--root', root], scanLog, true);
  };
  const listOf = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.slice(0, 500).filter((i) => i && typeof i === 'object') : []);

  return {
    // ---- the cloud (cloud.ts) ----
    'GET /api/cloud': () => ({ repo: cloudRepo(root), page: repoPage(cloudRepo(root)) }),
    'POST /api/cloud': (_q, b) => told(async () => { const repo = await connectCloud(root, b?.repo); return { repo, page: repoPage(repo) }; }),
    'GET /api/cloud-check': (q) => told(() => { const p = projectOf(q.get('project')); return { problems: cloudProblems(p), on: p.options.place === 'cloud', npm: fs.existsSync(path.join(p.workdir, 'package-lock.json')) }; }),

    // ---- the CLIs, their billing and the roles' models ----
    'GET /api/ai': async () => {
      const roles = rolesFor(root);
      const used = [...ROLE_KEYS.map((k) => roles[k]?.model), ...councilModels(roles.council)].filter((m): m is string => !!m);
      const clis = (await cliStates()).map((s) => {
        const auths = ['subscription', 'apiKey'];
        const waiting = [...new Set(used)].map(modelInfo).filter((m) => m?.minCli && cliFor(m.id) === s.cli && s.version && olderThan(s.version, m.minCli));
        const outdated = waiting.length ? { need: waiting.map((m) => m!.minCli!).sort((a, b) => (olderThan(a, b) ? 1 : -1))[0], models: waiting.map((m) => m!.label) } : null;
        let login: string | null = null;
        // The same sign-in as a line for the terminal, in case the browser page does not open.
        if (s.bin) try { const l = loginCommand(s.cli); login = [...Object.entries(l.env).filter(([k]) => k !== 'PATH').map(([k, v]) => `${k}=${shellWord(v)}`), shellWord(l.bin), ...l.args.map(shellWord)].join(' '); } catch { /* not installed */ }
        return { ...s, outdated, checks: Object.fromEntries(auths.map((a) => [a, check(s.cli, a)])), login, signingIn: c.alive(loginGui(s.cli)), loginLog: fs.existsSync(loginLog(s.cli)) ? tail(loginLog(s.cli), 12) : null };
      });
      return {
        clis, chosen: fs.existsSync(rolesFile(root)), preset: roles.preset ?? null, ...choiceOf(roles), needs: clisOf(roles),
        catalog: { ...modelCatalog(), models: modelCatalog().models.map((m) => ({ ...m, efforts: effortsOf(m.id) })) }, presets: listPresets(root).map((p) => ({ id: p.id, label: p.label, ...choiceOf(p.roles), usedBy: usersOf(p.id) })),
        offered: Object.fromEntries(VENDORS.map((v) => [v, offeredBy(v)])),
        cliOf: Object.fromEntries(VENDORS.map((v) => { const m = modelCatalog().models.find((x) => x.vendor === v)!.id; return [v, cliFor(m)]; })),
      };
    },
    'POST /api/ai-roles': (_q, b: RolesChoice) => told(() => { saveRoles(root, b); return { ok: true }; }),
    // A combination under a name: new without `id`, changed with it. Projects name one in their settings.
    'POST /api/preset-save': (_q, b) => told(() => ({ id: savePreset(root, b ?? {}) })),
    'POST /api/preset-remove': (_q, b) => told(() => {
      const users = usersOf(String(b?.id));
      if (users.length) throw new Error(`使っているプロジェクトがあるので消せません: ${users.join('、')}。先にプロジェクトの設定で別の組み合わせを選んでください`);
      removePreset(root, String(b?.id));
      return { ok: true };
    }),
    'POST /api/ai-key': (_q, b) => told(async () => { await storeKey(cliId(b?.cli), b?.key); known = null; return { ok: true }; }),
    'POST /api/ai-login': (_q, b) => told(() => {
      const cli = cliId(b?.cli);
      if (c.alive(loginGui(cli))) throw new Error('サインインの途中です。ブラウザの画面を確かめてください');
      const l = loginCommand(cli);
      fs.mkdirSync(aiDir(cli), { recursive: true });
      fs.rmSync(loginLog(cli), { force: true });
      const g: GuiRun = { pid: c.scriptSpawner(l.bin, l.args, l.env, loginLog(cli)), startedAt: new Date().toISOString(), log: loginLog(cli), action: 'start' };
      fs.writeFileSync(loginGui(cli), JSON.stringify(g, null, 2) + '\n');
      return { ok: true };
    }),
    // The same check every real start goes through, in an empty folder. A few cents, or a little of the subscription.
    'POST /api/ai-check': async (_q, b) => {
      const cli = cliId(b?.cli); const auth = b?.auth;
      if (auth !== 'subscription' && auth !== 'apiKey') throw c.fail(400, '支払い方を選んでください');
      if (!c.status && !(await cliStatus(cli)).bin) throw c.fail(409, `${cli} がこの Mac に見つかりません`);
      const work = path.join(aiDir(cli), 'work');
      fs.mkdirSync(work, { recursive: true });
      return c.spawnTracked(path.join(aiDir(cli), `${auth}.gui.json`), ['preflight', '--cli', cli, '--auth', auth, '--workdir', work, '--runs-root', path.join(aiDir(cli), 'records'), '--id', `check-${Date.now().toString(36)}`], path.join(aiDir(cli), `${auth}.log`), true);
    },
    // ---- newer models ----
    'GET /api/models-news': () => ({
      ...modelNews(), checking: c.alive(modelsGui), refreshing: c.alive(refreshGui), budgetUsd: MODELS_BUDGET_USD,
      refreshLog: fs.existsSync(refreshLog) ? tail(refreshLog, 20) : null, draft: catalogDraft(),
    }),
    // Free. The page asks for it by itself once a day (`auto`); a check that fails is not tried again within the hour.
    'POST /api/models-check': (_q, b) => {
      if (c.alive(modelsGui) || (b?.auto === true && Date.now() - startedAt(modelsGui) < 3_600_000)) return { started: false };
      c.spawnTracked(modelsGui, ['models-check'], modelsLog, true);
      return { started: true };
    },
    'POST /api/models-refresh': () => c.spawnTracked(refreshGui, ['models-refresh', '--root', root, ...rolesArgs(root)], refreshLog, true),
    'POST /api/models-decide': (_q, b) => told(() => { decideCatalog(b?.accept === true); return { ok: true }; }),
    'POST /api/models-ignore': (_q, b) => { ignoreModels((Array.isArray(b?.ids) ? b.ids : []).filter((x: unknown) => typeof x === 'string')); return { ok: true }; },
    // ---- the vendors' working notes ----
    'GET /api/guidance': () => ({
      budgetUsd: REFRESH_BUDGET_USD,
      vendors: guidanceViews(root).map((g) => {
        const log = path.join(guidanceWork(root), `${g.vendor}.log`);
        return { ...g, running: c.alive(path.join(guidanceWork(root), `${g.vendor}.gui.json`)), log: fs.existsSync(log) ? tail(log, 20) : null };
      }),
    }),
    'POST /api/guidance-refresh': (_q, b) => {
      const v = vendorId(b?.vendor);
      return c.spawnTracked(path.join(guidanceWork(root), `${v}.gui.json`), ['guidance-refresh', '--vendor', v, '--root', root, ...rolesArgs(root)], path.join(guidanceWork(root), `${v}.log`), true);
    },
    'POST /api/guidance-decide': (_q, b) => told(() => { decideDraft(root, vendorId(b?.vendor), b?.accept === true, typeof b?.text === 'string' ? b.text : undefined); return { ok: true }; }),
    // ---- the person's rules: shared, and one project's ----
    'GET /api/rules': () => {
      const shared = readRules(sharedRulesDir(root)).map(ruleView);
      return { shared, instructions: loadInstructions(root), library: libraryRules(root).map((r) => ({ ...ruleView(r), origin: r.origin, added: shared.some((s) => s.name === r.name) })) };
    },
    'GET /api/rules-local': () => ({ found: localRules() }),
    'GET /api/rule-local': (q) => told(() => ({ text: readLocalRule(q.get('place'), q.get('file')) })),
    'GET /api/project-rules': (q) => {
      const p = projectOf(q.get('project'));
      const free = fs.existsSync(freeRulesFile(p.runsRoot)) ? fs.readFileSync(freeRulesFile(p.runsRoot), 'utf8') : '';
      const picked = pickRules(readRules(sharedRulesDir(root)), readRules(ownRulesDir(p.runsRoot)), p.options.rules ?? {}, workFiles(p.workdir));
      return { free, rules: picked.map((r) => ({ ...ruleView(r), layer: r.layer, replaces: r.replaces, choice: r.choice, used: r.used, why: r.why })), chars: composeRules(picked, free).text?.length ?? 0 };
    },
    // Answers at once with the last figures and asks the CLIs again behind it, at most every five minutes.
    'GET /api/usage': () => { for (const v of ['anthropic', 'openai'] as const) void refreshPlan(v, 5 * 60_000, c.askUsage); return { vendors: usageOf(root), keepPct: keepPct(root) }; },
    'POST /api/usage-refresh': async (_q, b) => { const v = vendorId(b?.vendor); if (v !== 'google') await refreshPlan(v, 10_000, c.askUsage); return { ok: true }; },
    'POST /api/usage-keep': (_q, b) => told(() => { saveKeepPct(root, b?.keepPct); return { ok: true }; }),
    'POST /api/usage-balance': (_q, b) => told(() => { saveBalance(root, vendorId(b?.vendor), b?.usd); return { ok: true }; }),
    'POST /api/instructions': (_q, b) => told(() => { saveInstructions(root, b?.text); return { ok: true }; }),
    // Everything the studio itself tells the roles. To read: the code relies on the forms these texts ask for.
    'GET /api/system-prompts': () => {
      const text = (f: string) => fs.readFileSync(path.join(PROMPTS_DIR, f), 'utf8');
      return {
        fixed: loadFixedRules(), fixedJa: fs.readFileSync(FIXED_RULES_JA, 'utf8'), environment: ENVIRONMENT_NOTE, progress: PROGRESS_NOTE,
        roles: loadCatalog().roles.filter((r) => r.status === 'active').map((r) => ({ id: r.id, name: r.name, purpose: r.purpose, prompts: r.prompts.map((f) => ({ file: f, text: text(f), summary: promptSummary(f) })) })),
      };
    },
    // Without `project` the shared rules are meant, with `library` the samples. A run already going keeps the text it started with.
    'POST /api/rule-save': (_q, b) => told(() => {
      if (b?.library === true && b?.replace !== true && libraryRules(root).some((r) => r.name === b?.name)) throw new Error(`同じ名前のひな形がもうあります: ${b.name}`);
      return ruleView(saveRule(rulesDirOf(b), b?.name, b?.text, b?.replace === true));
    }),
    'POST /api/rule-remove': (_q, b) => told(() => { removeRule(rulesDirOf(b), b?.name); return { ok: true }; }),
    'POST /api/rule-choice': (_q, b) => told(() => {
      const p = projectOf(b?.project);
      const { [String(b?.name)]: _old, ...rest } = p.options.rules ?? {};
      updateOptions(p.runsRoot, { rules: b?.choice === 'auto' ? rest : { ...rest, [String(b?.name)]: b?.choice } });
      return { ok: true };
    }),
    'POST /api/project-rules': (_q, b) => told(() => {
      const p = projectOf(b?.project);
      const text = typeof b?.text === 'string' ? b.text.trim() : '';
      if (text.length > 20_000) throw new Error('長すぎます（上限 20000文字）');
      if (text) { fs.mkdirSync(inputsDir(p.runsRoot), { recursive: true }); fs.writeFileSync(freeRulesFile(p.runsRoot), text + '\n'); } else fs.rmSync(freeRulesFile(p.runsRoot), { force: true });
      return { ok: true };
    }),
    // ---- the skill library ----
    // Free: SkillSpector goes into a folder of its own, and works without a network afterwards.
    'POST /api/scanner-install': () => told(() => {
      if (c.alive(toolGui)) throw new Error('もう入れているところです');
      fs.mkdirSync(path.dirname(toolLog), { recursive: true }); fs.rmSync(toolLog, { force: true });
      const g: GuiRun = { pid: c.scriptSpawner('/bin/bash', [path.join(SCRIPTS_DIR, 'skillspector-setup.sh'), scannerDir()], {}, toolLog), startedAt: new Date().toISOString(), log: toolLog, action: 'start' };
      fs.writeFileSync(toolGui, JSON.stringify(g, null, 2) + '\n');
      return { ok: true };
    }),
    'POST /api/skills-scan': () => { scanNew(true); return { ok: true }; },
    'GET /api/skills': () => {
      const ready = scannerReady();
      const installing = c.alive(toolGui);
      if (ready && !installing) scanNew(); // whatever way a skill came in, and right after the tool was installed
      const used: Record<string, string[]> = {};
      for (const p of listProjects(root)) for (const n of new Set([...(p.project?.options.skills?.build ?? []), ...(p.project?.options.skills?.audit ?? [])])) (used[n] ??= []).push(p.project?.title ?? p.name);
      return { scanner: { ready, installing, scanning: c.alive(scanGui), failed: !ready && !installing && fs.existsSync(toolLog) ? tail(toolLog, 8) : null }, skills: listSkills(root).map((s) => ({ ...s, scan: s.scan && { ...s.scan, strong: strong(s.scan).length }, alone: aloneBecause(s, ready), usedBy: used[s.name] ?? [] })), fetched: fs.existsSync(fetchedFile) ? JSON.parse(fs.readFileSync(fetchedFile, 'utf8')) : null };
    },
    'GET /api/skills-local': () => ({ found: localSkills(root) }),
    'GET /api/skill-file': (q) => told(() => ({ text: skillFile(root, q.get('name') ?? '', q.get('file') ?? '') })),
    'POST /api/skills-fetch': (_q, b) => told(async () => {
      const url = String(b?.url ?? '').trim();
      const r = { url, at: new Date().toISOString(), found: await fetchSkills(root, url) };
      fs.writeFileSync(fetchedFile, JSON.stringify(r, null, 2) + '\n');
      return r;
    }),
    'POST /api/skills-import': (_q, b) => told(() => { const results = importMany(root, listOf(b?.picks).map((x) => ({ from: String(x.from ?? ''), source: String(x.source ?? '') }))); recompare(); return { results }; }),
    'POST /api/skills-import-path': (_q, b) => told(() => importSkill(root, String(b?.path ?? '').trim())),
    'POST /api/skills-write': (_q, b) => told(() => writeSkill(root, String(b?.text ?? ''))),
    'POST /api/skill-approve': (_q, b) => told(() => approveSkill(root, String(b?.name ?? ''), String(b?.hash ?? ''))),
    'POST /api/skills-approve': (_q, b) => told(() => ({ results: approveMany(root, listOf(b?.picks).map((x) => ({ name: String(x.name ?? ''), hash: String(x.hash ?? '') }))) })),
    'POST /api/skill-remove': (_q, b) => told(() => { removeSkill(root, String(b?.name ?? '')); recompare(); return { ok: true }; }),
  };
}
