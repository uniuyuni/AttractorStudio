/**
 * Where everything the studio keeps lives. One folder, HOME (~/.attractorstudio; `--root DIR` or STUDIO_HOME for another):
 *
 *   settings/   the person's: skills, rules, rule samples, instructions, models. May be kept under git.
 *   projects/   per project (projects/<name>): its settings, inputs and the records of its runs
 *   archives/   projects taken out of the studio: their records, one compressed file each (archive.ts)
 *   copies/     per project and run: the copy of the person's folder a run worked in (workCopy.ts), until they took its work in
 *   data/       what was learned over all projects, and the ledger of runs
 *   cache/      can be deleted while nothing runs: copies for the roles, VM build output, logs, fetched lists
 *   tools/      can be installed again: Tart, the skill checker
 *   secrets/    sign-in of the studio's own Codex, the key into the VMs. Never under git.
 *
 * To back up: settings, projects, archives and data; copies as long as a run's work was not taken in. The projects' own code is elsewhere (workBase, or the folder the person chose).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** True on the throwaway machine of a cloud run (cloudJob.ts). */
export const inCloud = () => process.env.STUDIO_IN_CLOUD === '1';

export const studioHome = () => process.env.STUDIO_HOME ?? path.join(os.homedir(), '.attractorstudio');

export const settingsDir = (home: string) => path.join(home, 'settings');
export const projectsDir = (home: string) => path.join(home, 'projects');
export const dataDir = (home: string) => path.join(home, 'data');
export const cacheDir = (home: string) => path.join(home, 'cache');
/** Records and logs of the web readers (vendors' notes, models). */
export const guidanceWork = (home: string) => path.join(cacheDir(home), 'guidance');
/** These belong to this Mac, whatever `--root` says. */
export const toolsDir = () => path.join(studioHome(), 'tools');
export const secretsDir = () => path.join(studioHome(), 'secrets');

/** The studio folder a project's records folder is in. Records kept elsewhere (`--runs-root`) go with the usual one. */
export function homeOf(runsRoot: string): string {
  const d = path.dirname(runsRoot);
  return path.basename(d) === 'projects' ? path.dirname(d) : studioHome();
}

/** Where a new project's own folder goes unless the person names one. A studio folder made for a trial keeps it inside. */
export function workBase(home: string): string {
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  return real(home) === real(path.join(os.homedir(), '.attractorstudio')) ? path.join(os.homedir(), 'Projects') : path.join(home, 'work');
}

/** Makes the folders; harmless when they are there. */
export function ensureHome(home: string): string {
  for (const d of [settingsDir, projectsDir, dataDir, cacheDir]) fs.mkdirSync(d(home), { recursive: true, mode: 0o700 });
  return home;
}

/** Makes secrets/, closed to others and refused by any git. */
export function ensureSecrets(home = studioHome()): void {
  const d = path.join(home, 'secrets');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const ignore = path.join(d, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
}

/** Writes one JSON file, making its folder. */
export function writeJson(file: string, v: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
}
