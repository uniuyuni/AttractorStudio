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
import { findSdk } from './android.ts';
import { TART_BIN } from './vm.ts';

export interface VmRow { name: string; state: string; sizeGb: number | null; kind: 'golden' | 'project' | 'leftover' | 'temp' | 'other'; usedBy: string[] }
export interface VmRecipe { id: string; label: string; /** Run in this order. */ scripts: string[]; detail: string; xcode?: boolean;
  /** The VM's disk; the golden VM's 50 GB is nearly full with Xcode in it. */ diskGb?: number;
  /** Adds scripts/vm-android.sh; 'if-there' only where this Mac has an Android SDK. */ android?: 'if-there' | 'needed';
  /** Works on one project, in a VM that exists. */ project?: boolean }

export const GOLDEN = 'studio-gui-base';
export const LEFTOVER_RE = /^tmp-studio-[a-z0-9]+-[a-z0-9]+$/;
export const VM_LOG_DIR = path.join(os.homedir(), 'Prototype', 'AttractorStudio', 'vm-logs');

/** What a project VM can be made with (paths inside studio/). */
export const RECIPES: VmRecipe[] = [
  { id: 'dev', label: '全部入り（Swift と XCTest、Python と Kivy、Node、Android）', scripts: ['trials/quadfinder/vm-prepare-xcode.sh', 'trials/color-enhancer/vm-prepare.sh', 'scripts/vm-node.sh'], xcode: true, android: 'if-there', diskGb: 70,
    detail: 'ふつうはこれ1つで足ります。どのプロジェクトも同じ VM の使い捨ての写しを使うので、実行どうしは混ざりません。この Mac の Xcode を読み取り専用で貸して写します（30 分前後）。Android の道具は、この Mac に Android SDK があるときだけ入ります。' },
  { id: 'android', label: 'Android（この Mac の SDK を写す）', scripts: [], android: 'needed', detail: '今ある VM に足すときは、下の「その中で入れ直す」を選んでください。ライブラリは、次の作り方でプロジェクトごとに入れます。' },
  { id: 'gradle-libs', label: 'Android プロジェクトのライブラリ', scripts: ['scripts/vm-gradle-libs.sh'], project: true, detail: '今ある VM に、選んだプロジェクトが使うライブラリを入れます。ネットを開けている間に、プロジェクトの写しを VM の中で1回ビルドします。ライブラリを変えたら、もう一度行ってください。' },
  { id: 'swift-clt', label: 'Swift（コマンドラインツール）', scripts: ['trials/quadfinder/vm-prepare.sh'], detail: 'Apple のコマンドラインツールを入れます。XCTest は入りません（Swift Testing は使えます）。' },
  { id: 'swift-xcode', label: 'Swift と XCTest（この Mac の Xcode を写す）', scripts: ['trials/quadfinder/vm-prepare-xcode.sh'], xcode: true, detail: 'この Mac の Xcode を読み取り専用で貸して VM に写します。数 GB の空きと 10〜20 分かかります。' },
  { id: 'python-kivy', label: 'Python と Kivy', scripts: ['trials/color-enhancer/vm-prepare.sh'], detail: '色補正の題材で使った Python の画面アプリ用です。' },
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
  if (!LEFTOVER_RE.test(name)) throw new Error('ここで消せるのは、実行が残した使い捨ての写し（tmp-studio-…）だけです');
  if (anyRunGoing) throw new Error('実行中の回があります。その VM かもしれないので、終わってから消してください');
  const row = listVms(projectVms, tart).vms.find((v) => v.name === name);
  if (!row) throw new Error(`その VM はありません: ${name}`);
  if (row.kind !== 'leftover') throw new Error(`${name} は ${row.state} です。止まっている消し残りだけを消せます`);
  execFileSync(tart, ['delete', name], { timeout: 120_000 });
}

export const vmLogFile = (name: string) => path.join(VM_LOG_DIR, `prepare-${name}.log`);

/** The command that makes (or updates) a project VM; serve.ts starts it detached. */
export function prepareCommand(studioDir: string, name: string, recipeId: string, reuse: boolean, host: { xcodePath?: () => string; sdk?: string | null; projectDir?: string } = {}):
  { cmd: string; args: string[]; env: Record<string, string> } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name === GOLDEN || LEFTOVER_RE.test(name)) throw new Error('VM の名前には英数字と . - _ が使えます。元の VM や使い捨ての写しの名前は使えません');
  const r = RECIPES.find((x) => x.id === recipeId);
  if (!r) throw new Error(`その作り方はありません: ${recipeId}`);
  const env: Record<string, string> = reuse || r.project ? { REUSE: '1' } : {};
  const scripts = [...r.scripts];
  if (r.diskGb) env.DISK_GB = String(r.diskGb);
  if (r.xcode) {
    const dev = (host.xcodePath ?? (() => execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim()))(); // .../Xcode.app/Contents/Developer
    const app = path.dirname(path.dirname(dev));
    if (!app.endsWith('.app')) throw new Error(`この Mac で Xcode が選ばれていません（xcode-select -p は ${dev}）。先に Xcode を入れてください`);
    env.SHARE = app;
  }
  if (r.android) {
    const sdk = host.sdk !== undefined ? host.sdk : findSdk();
    if (sdk) { env.SHARE_ANDROID = sdk; scripts.push('scripts/vm-android.sh'); }
    else if (r.android === 'needed') throw new Error('この Mac に Android SDK がありません。先に Android Studio で入れてください');
  }
  if (r.project) {
    if (!host.projectDir) throw new Error('プロジェクトを選んでください');
    if (!fs.existsSync(path.join(host.projectDir, 'gradlew'))) throw new Error('そのプロジェクトには gradlew がありません');
    env.SHARE_PROJECT = host.projectDir;
  }
  return { cmd: 'bash', args: [path.join(studioDir, 'scripts', 'vm-prepare.sh'), name, scripts.map((s) => path.join(studioDir, s)).join(',')], env };
}
