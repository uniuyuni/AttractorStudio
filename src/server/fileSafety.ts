import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function safeResolveWithin(baseDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^[/]+/, '');
  const resolvedBase = fs.realpathSync(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanRel);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('不正な相対パスが指定されました: ' + relPath);
  }

  let existingAncestor = resolvedTarget;
  while (!fs.existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) break;
    existingAncestor = parent;
  }
  const realAncestor = fs.realpathSync(existingAncestor);
  if (realAncestor !== resolvedBase && !realAncestor.startsWith(resolvedBase + path.sep)) {
    throw new Error('シンボリックリンク経由でワークスペース外へアクセスできません: ' + relPath);
  }
  if (fs.existsSync(resolvedTarget) && fs.lstatSync(resolvedTarget).isSymbolicLink()) {
    throw new Error('シンボリックリンクへの直接操作は許可されていません: ' + relPath);
  }
  return resolvedTarget;
}

export function writeFileAtomically(targetPath: string, content: string): number {
  const directory = path.dirname(targetPath);
  fs.mkdirSync(directory, { recursive: true });
  const existingStat = fs.existsSync(targetPath) ? fs.lstatSync(targetPath) : null;
  if (existingStat?.isSymbolicLink()) {
    throw new Error('シンボリックリンクへの書き込みは許可されていません: ' + targetPath);
  }
  const mode = existingStat?.mode ? existingStat.mode & 0o777 : 0o644;
  const tempPath = path.join(directory, '.' + path.basename(targetPath) + '.' + process.pid + '.' + randomUUID() + '.tmp');
  let descriptor: number | null = null;

  try {
    descriptor = fs.openSync(tempPath, 'wx', mode);
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
    const expectedBytes = Buffer.byteLength(content, 'utf8');
    const stagedBytes = fs.fstatSync(descriptor).size;
    if (stagedBytes !== expectedBytes) {
      throw new Error('置換前のサイズ検証に失敗しました (expected=' + expectedBytes + ', actual=' + stagedBytes + '): ' + targetPath);
    }
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(tempPath, targetPath);

    const actualBytes = fs.statSync(targetPath).size;
    if (actualBytes !== expectedBytes) {
      throw new Error('原子的書き込み後のサイズ検証に失敗しました (expected=' + expectedBytes + ', actual=' + actualBytes + '): ' + targetPath);
    }
    return actualBytes;
  } catch (error) {
    if (descriptor !== null) {
      try { fs.closeSync(descriptor); } catch { /* best-effort close */ }
    }
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { /* best-effort cleanup */ }
    throw error;
  }
}
