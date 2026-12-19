/**
 * VMs for the GUI: list what Tart holds, make a project VM from a recipe (scripts/vm-prepare.sh, run detached with
 * its log), and clean up the throwaway copies a broken run left behind. Deleting is offered only for those leftovers
 * (tmp-studio-*, stopped, while no run is going) and needs the person's two presses in the GUI.
 * Installing Tart itself (scripts/vm-setup.sh) stays in the Terminal.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TART_BIN } from './vm.ts';

export interface VmRow { name: string; state: string; sizeGb: number | null; kind: 'golden' | 'project' | 'leftover' | 'temp' | 'other'; usedBy: string[] }
export interface VmRecipe { id: string; label: string; script: string; detail: string; xcode?: boolean }

export const GOLDEN = 'studio-gui-base';
export const LEFTOVER_RE = /^tmp-studio-[a-z0-9]+-[a-z0-9]+$/;
export const VM_LOG_DIR = path.join(os.homedir(), 'Prototype', 'AttractorStudio', 'vm-logs');

/** What a project VM can be made with (paths inside studio/). */
export const RECIPES: VmRecipe[] = [
  { id: 'swift-clt', label: 'Swift（コマンドラインツール）', script: 'trials/quadfinder/vm-prepare.sh', detail: 'Apple のコマンドラインツールを入れます。XCTest は入りません（Swift Testing は使えます）。' },
  { id: 'swift-xcode', label: 'Swift と XCTest（この Mac の Xcode を写す）', script: 'trials/quadfinder/vm-prepare-xcode.sh', xcode: true, detail: 'この Mac の Xcode を読み取り専用で貸して VM に写します。数 GB の空きと 10〜20 分かかります。' },
  { id: 'python-kivy', label: 'Python と Kivy', script: 'trials/color-enhancer/vm-prepare.sh', detail: '色補正の題材で使った Python の画面アプリ用です。' },
];

export const tartAvailable = (tart = TART_BIN) => fs.existsSync(tart);

/** Parses `tart list --format json` (field names differ a little between Tart versions). */
export function parseTartList(json: string, projectVms: Record<string, string[]>): VmRow[] {
  let raw: any[] = [];
  try { raw = JSON.parse(json); } catch { return []; }
  return raw.filter((o) => o && (o.Source ?? o.source ?? 'local') === 'local').map((o) => {
    const name = String(o.Name ?? o.name ?? '');
    const state = String(o.State ?? o.state ?? (o.Running ? 'running' : 'stopped')).toLowerCase();
    const size = Number(o.Size ?? o.Disk ?? o.size ?? NaN);
    const usedBy = projectVms[name] ?? [];
    const kind: VmRow['kind'] = name === GOLDEN ? 'golden' : usedBy.length ? 'project' : LEFTOVER_RE.test(name) ? (state === 'running' ? 'temp' : 'leftover') : 'other';
    return { name, state, sizeGb: Number.isFinite(size) ? size : null, kind, usedBy };
  }).filter((r) => r.name);
}

export function listVms(projectVms: Record<string, string[]>, tart = TART_BIN): { available: boolean; vms: VmRow[] } {
  if (!tartAvailable(tart)) return { available: false, vms: [] };
  const out = execFileSync(tart, ['list', '--format', 'json'], { encoding: 'utf8', timeout: 30_000 });
  return { available: true, vms: parseTartList(out, projectVms) };
}

/** Deletes one leftover; refuses anything else. */
export function deleteLeftover(name: string, anyRunGoing: boolean, projectVms: Record<string, string[]>, tart = TART_BIN): void {
  if (!LEFTOVER_RE.test(name)) throw new Error('only the throwaway copies a run left behind (tmp-studio-...) can be deleted here');
  if (anyRunGoing) throw new Error('a run is going; its VM may be one of these. Delete leftovers when no run is going');
  const row = listVms(projectVms, tart).vms.find((v) => v.name === name);
  if (!row) throw new Error(`no such VM: ${name}`);
  if (row.kind !== 'leftover') throw new Error(`${name} is ${row.state}; only a stopped leftover can be deleted`);
  execFileSync(tart, ['delete', name], { timeout: 120_000 });
}

export const vmLogFile = (name: string) => path.join(VM_LOG_DIR, `prepare-${name}.log`);

/** The command that makes (or updates) a project VM; serve.ts starts it detached. */
export function prepareCommand(studioDir: string, name: string, recipeId: string, reuse: boolean, xcodePath: () => string = () => execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim()):
  { cmd: string; args: string[]; env: Record<string, string> } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name === GOLDEN || LEFTOVER_RE.test(name)) throw new Error('the VM name may use letters, digits, dot, dash and underscore, and must not be the base VM or a throwaway name');
  const r = RECIPES.find((x) => x.id === recipeId);
  if (!r) throw new Error(`no such recipe: ${recipeId}`);
  const env: Record<string, string> = reuse ? { REUSE: '1' } : {};
  if (r.xcode) {
    const dev = xcodePath(); // .../Xcode.app/Contents/Developer
    const app = path.dirname(path.dirname(dev));
    if (!app.endsWith('.app')) throw new Error(`Xcode is not selected on this Mac (xcode-select -p gives ${dev}); install Xcode first`);
    env.SHARE = app;
  }
  return { cmd: 'bash', args: [path.join(studioDir, 'scripts', 'vm-prepare.sh'), name, path.join(studioDir, r.script)], env };
}
