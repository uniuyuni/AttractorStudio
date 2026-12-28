import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

/** What the Mac's own open panel may return: a folder, a file, or either. */
export type ChooseKind = 'folder' | 'file' | 'any';
export type Chooser = (kind: ChooseKind, start: string, message: string) => Promise<string>;

/** The panel, brought to the front from a process that has no window of its own. Prints the chosen path, or nothing. */
const PANEL = `ObjC.import('AppKit');
function run([kind, start, message]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  const p = $.NSOpenPanel.openPanel;
  p.canChooseDirectories = kind !== 'file';
  p.canChooseFiles = kind !== 'folder';
  p.canCreateDirectories = kind === 'folder';
  p.allowsMultipleSelection = false;
  p.showsHiddenFiles = kind === 'any';
  p.message = message;
  p.prompt = '選ぶ';
  p.directoryURL = $.NSURL.fileURLWithPath(start);
  app.activateIgnoringOtherApps(true);
  return Number(p.runModal) === 1 ? ObjC.unwrap(p.URL.path) : '';
}`;

export const macChooser: Chooser = (kind, start, message) => new Promise((resolve, reject) => {
  if (process.platform !== 'darwin') return reject(new Error('選ぶ画面は Mac でだけ使えます。場所を書いてください'));
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PANEL, kind, start, message], { timeout: 10 * 60_000 }, (e, out) =>
    (e ? reject(new Error('選ぶ画面を開けませんでした。場所を書いてください')) : resolve(out.replace(/\n$/, ''))));
});

let open = false;
/** Asks the person for a place on this Mac. `null` when they closed the panel. One panel at a time. */
export async function choose(chooser: Chooser, kind: unknown, start: unknown, message: unknown): Promise<{ path: string; folder: boolean } | null> {
  if (kind !== 'folder' && kind !== 'file' && kind !== 'any') throw new Error('選ぶものが分かりません');
  if (open) throw new Error('選ぶ画面はもう開いています。ほかの窓の後ろにないか見てください');
  const from = typeof start === 'string' && fs.existsSync(start) ? start : os.homedir();
  open = true;
  try {
    const p = await chooser(kind, from, typeof message === 'string' ? message.slice(0, 200) : '');
    return p ? { path: p, folder: fs.statSync(p).isDirectory() } : null;
  } finally { open = false; }
}
