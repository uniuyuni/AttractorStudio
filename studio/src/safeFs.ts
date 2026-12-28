/**
 * File access for places a role can write to (its work folder). A role could put a link there that points outside, and
 * the facilitator is not confined, so it must never read or write through one on the role's behalf.
 */
import fs from 'node:fs';
import path from 'node:path';

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

/** `<base>/<parts>` when every part below `base` is a real folder (made when missing); throws when one is a link. */
export function realDir(base: string, ...parts: string[]): string {
  let dir = fs.realpathSync(base);
  for (const p of parts) {
    dir = path.join(dir, p);
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!st) fs.mkdirSync(dir);
    else if (!st.isDirectory()) throw new Error(`${p} is not a plain folder`);
  }
  return dir;
}

/** The opened file is the one the path names, in a folder that is still a real one. */
function sameFile(fd: number, file: string): boolean {
  const a = fs.fstatSync(fd); const b = fs.lstatSync(file, { throwIfNoEntry: false });
  return !!b && a.isFile() && a.nlink === 1 && a.ino === b.ino && a.dev === b.dev && fs.realpathSync(path.dirname(file)) === path.dirname(file);
}

/** Text of a plain file, or null when it is missing, a link, a pipe, shared with another name, or too large. */
export function readPlain(file: string, maxBytes = 5 * 1024 * 1024): string | null {
  let fd: number;
  let real: string;
  try { real = path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); fd = fs.openSync(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch { return null; }
  try { return sameFile(fd, real) && fs.fstatSync(fd).size <= maxBytes ? fs.readFileSync(fd, 'utf8') : null; } finally { fs.closeSync(fd); }
}

/** Copy the plain file `<base>/<rel>` to `to`. False when it is missing, a link out of `base`, or not a plain file. */
export function copyPlain(base: string, rel: string, to: string): boolean {
  let fd: number; let real: string;
  try { real = fs.realpathSync(path.resolve(base, rel)); fd = fs.openSync(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch { return false; }
  try {
    if (!real.startsWith(fs.realpathSync(base) + path.sep) || !sameFile(fd, real)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const out = fs.openSync(to, 'w', 0o600);
    try {
      const buf = Buffer.alloc(1 << 20);
      for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) fs.writeSync(out, buf, 0, n);
    } finally { fs.closeSync(out); }
    return true;
  } finally { fs.closeSync(fd); }
}

/** Write a new file in `dir` (from realDir), replacing whatever has that name without following it. */
export function writePlain(dir: string, name: string, data: string | Buffer, mode = 0o644): void {
  const file = path.join(dir, name);
  fs.rmSync(file, { force: true, recursive: true });
  const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode);
  try {
    if (!sameFile(fd, file)) throw new Error(`${name} could not be written safely`);
    fs.writeFileSync(fd, data);
  } finally { fs.closeSync(fd); }
}
