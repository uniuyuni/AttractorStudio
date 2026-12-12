import type { ActionLogEntry, BlueprintFile, ControlDirective, PatternEntry, RevisionSnapshot } from '../types.ts';

interface DirectoryHandleLike {
  name: string;
  kind: 'directory';
  entries(): AsyncIterableIterator<[string, DirectoryHandleLike | FileHandleLike]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

interface FileHandleLike {
  name: string;
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}

export type LocalDirHandle = DirectoryHandleLike;

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__', 'coverage']);

const INTERESTING_FILES = new Set([
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'README.md',
  'CLAUDE.md',
  '.mcp.json',
]);

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export function isRunningInIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function buildLocalSyncCommand(files: BlueprintFile[], summary: string): string {
  const payload = {
    summary,
    files: files.map((f) => ({ path: f.path, content: f.content })),
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);

  const script = [
    "const fs=require('fs'),path=require('path');",
    `const data=JSON.parse(Buffer.from('${b64}','base64').toString('utf8'));`,
    "const rev='rev-'+new Date().toISOString().replace(/[:.]/g,'-');",
    "const before={};const after={};const changed=[];",
    "for(const f of data.files){",
    "const abs=path.resolve(process.cwd(),f.path);",
    "const prev=fs.existsSync(abs)?fs.readFileSync(abs,'utf8'):null;",
    "if(prev!==f.content){before[f.path]=prev;after[f.path]=f.content;changed.push(f.path);}",
    "}",
    "const histDir=path.join(process.cwd(),'.claude','history',rev);",
    "fs.mkdirSync(histDir,{recursive:true});",
    "fs.writeFileSync(path.join(histDir,'manifest.json'),JSON.stringify({revisionId:rev,timestamp:new Date().toISOString(),trigger:'initial_setup',summary:data.summary,targetLabel:path.basename(process.cwd()),changedPaths:changed,beforeFiles:before,afterFiles:after},null,2));",
    "for(const f of data.files){const abs=path.resolve(process.cwd(),f.path);fs.mkdirSync(path.dirname(abs),{recursive:true});fs.writeFileSync(abs,f.content,'utf8');}",
    "console.log('Deployed '+data.files.length+' files (snapshot: '+rev+')');",
  ].join('');

  const escaped = script.replace(/"/g, '\\"');
  return `node -e "${escaped}"`;
}

export async function pickLocalDirectory(): Promise<LocalDirHandle> {
  const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<LocalDirHandle> })
    .showDirectoryPicker;
  if (!picker) {
    throw new Error('お使いのブラウザは File System Access API に未対応です（Chrome / Edge 最新版を推奨）。');
  }
  return picker({ mode: 'readwrite' });
}

async function readFileAtPath(root: LocalDirHandle, relPath: string): Promise<string | null> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try {
      dir = await dir.getDirectoryHandle(parts[i]);
    } catch {
      return null;
    }
  }
  try {
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1]);
    const file = await fileHandle.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

async function writeFileAtPath(root: LocalDirHandle, relPath: string, content: string): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

async function deleteFileAtPath(root: LocalDirHandle, relPath: string): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try {
      dir = await dir.getDirectoryHandle(parts[i]);
    } catch {
      return;
    }
  }
  try {
    await dir.removeEntry(parts[parts.length - 1]);
  } catch {
    // ignore missing file
  }
}

export async function scanLocalDirectory(root: LocalDirHandle): Promise<{
  label: string;
  keyFiles: string[];
  existingFilesContent: Record<string, string>;
}> {
  const keyFiles: string[] = [];
  const existingFilesContent: Record<string, string> = {};

  async function walk(dir: LocalDirHandle, prefix: string, depth: number) {
    if (depth > 4 || keyFiles.length >= 160) return;
    for await (const [name, handle] of dir.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') {
        if (IGNORED_DIRS.has(name) || name === '.claude/history') continue;
        await walk(handle, rel, depth + 1);
      } else {
        keyFiles.push(rel);
        const isClaudeConfig = rel.startsWith('.claude/') && !rel.startsWith('.claude/history/');
        if (INTERESTING_FILES.has(rel) || isClaudeConfig || rel.startsWith('mcp-pattern-server/')) {
          try {
            const file = await handle.getFile();
            if (file.size <= 120_000) {
              existingFilesContent[rel] = await file.text();
            }
          } catch {
            // skip unreadable files
          }
        }
      }
      if (keyFiles.length >= 160) break;
    }
  }

  await walk(root, '', 0);
  return {
    label: root.name,
    keyFiles: keyFiles.sort(),
    existingFilesContent,
  };
}

export async function deployFilesToLocalDirectory(
  root: LocalDirHandle,
  files: BlueprintFile[],
  trigger: RevisionSnapshot['trigger'],
  summary: string
): Promise<RevisionSnapshot> {
  if (!Array.isArray(files)) throw new Error('配置ファイル一覧が不正です。');
  const seenPaths = new Set<string>();
  const validatedFiles = files.map((file) => {
    if (!file || typeof file.content !== 'string') throw new Error('ファイル内容が不正です。');
    const cleanPath = normalizeSafeRelPath(file.path);
    if (file.content.trim().length === 0 && !cleanPath.endsWith('.gitkeep')) {
      throw new Error(`空のファイル内容 (0KB) は配置できません: ${cleanPath}`);
    }
    if (seenPaths.has(cleanPath)) throw new Error(`同じファイルが複数回指定されています: ${cleanPath}`);
    seenPaths.add(cleanPath);
    return { ...file, path: cleanPath };
  });

  const revisionId = `rev-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const beforeFiles: Record<string, string | null> = {};
  const afterFiles: Record<string, string> = {};
  const changedPaths: string[] = [];

  for (const file of validatedFiles) {
    const existing = await readFileAtPath(root, file.path);
    if (existing !== file.content) {
      beforeFiles[file.path] = existing;
      afterFiles[file.path] = file.content;
      changedPaths.push(file.path);
    }
  }

  const snapshot: RevisionSnapshot = {
    revisionId,
    timestamp: new Date().toISOString(),
    trigger,
    summary,
    targetLabel: root.name,
    changedPaths,
    beforeFiles,
    afterFiles,
  };

  // Persist snapshot manifest inside .claude/history/<revisionId>/manifest.json before overwriting
  await writeFileAtPath(
    root,
    `.claude/history/${revisionId}/manifest.json`,
    JSON.stringify(snapshot, null, 2) + '\n'
  );

  try {
    for (const file of validatedFiles) {
      await writeFileAtPath(root, file.path, file.content);
    }
  } catch (writeError) {
    const rollbackErrors: string[] = [];
    for (const relPath of changedPaths) {
      try {
        const previous = beforeFiles[relPath];
        if (previous === null) {
          await deleteFileAtPath(root, relPath);
        } else if (typeof previous === 'string') {
          await writeFileAtPath(root, relPath, previous);
        }
      } catch (rollbackError) {
        rollbackErrors.push(relPath + ': ' + (rollbackError instanceof Error ? rollbackError.message : String(rollbackError)));
      }
    }
    if (rollbackErrors.length === 0) {
      try {
        await deleteFileAtPath(root, `.claude/history/${revisionId}/manifest.json`);
      } catch (manifestError) {
        rollbackErrors.push('.claude/history/' + revisionId + '/manifest.json: ' + (manifestError instanceof Error ? manifestError.message : String(manifestError)));
      }
    }
    const originalMessage = writeError instanceof Error ? writeError.message : String(writeError);
    if (rollbackErrors.length > 0) {
      throw new Error('ローカル配置に失敗し、自動復旧も一部失敗しました: ' + originalMessage + ' / 復旧失敗: ' + rollbackErrors.join('; '));
    }
    throw new Error('ローカル配置に失敗したため、変更前の状態へ自動復旧しました: ' + originalMessage);
  }

  return snapshot;
}

export async function rollbackLocalDirectory(
  root: LocalDirHandle,
  targetSnapshot: RevisionSnapshot
): Promise<RevisionSnapshot> {
  const rollbackId = `rev-${new Date().toISOString().replace(/[:.]/g, '-')}-rollback`;
  const preRollbackBefore: Record<string, string | null> = {};
  const restoredAfter: Record<string, string> = {};

  for (const relPath of targetSnapshot.changedPaths) {
    preRollbackBefore[relPath] = await readFileAtPath(root, relPath);
    const revertContent = targetSnapshot.beforeFiles[relPath];
    if (revertContent === null || revertContent === undefined) {
      await deleteFileAtPath(root, relPath);
    } else {
      await writeFileAtPath(root, relPath, revertContent);
      restoredAfter[relPath] = revertContent;
    }
  }

  const rollbackRecord: RevisionSnapshot = {
    revisionId: rollbackId,
    timestamp: new Date().toISOString(),
    trigger: 'rollback',
    summary: `世代 ${targetSnapshot.revisionId} の変更前状態へロールバック`,
    targetLabel: root.name,
    changedPaths: [...targetSnapshot.changedPaths],
    beforeFiles: preRollbackBefore,
    afterFiles: restoredAfter,
  };

  await writeFileAtPath(
    root,
    `.claude/history/${rollbackId}/manifest.json`,
    JSON.stringify(rollbackRecord, null, 2) + '\n'
  );

  return rollbackRecord;
}

export async function readLiveProjectState(root: LocalDirHandle): Promise<{
  logs: ActionLogEntry[];
  patterns: PatternEntry[] | null;
  directive: ControlDirective | null;
}> {
  const [logsRaw, patternsRaw, directiveRaw] = await Promise.all([
    readFileAtPath(root, '.claude/logs/actions.jsonl'),
    readFileAtPath(root, '.claude/patterns/patterns.json'),
    readFileAtPath(root, '.claude/control/directive.json'),
  ]);

  const logs: ActionLogEntry[] = logsRaw
    ? logsRaw
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as ActionLogEntry];
          } catch {
            return [];
          }
        })
    : [];

  let patterns: PatternEntry[] | null = null;
  if (patternsRaw) {
    try {
      const parsed = JSON.parse(patternsRaw) as PatternEntry[];
      if (Array.isArray(parsed)) patterns = parsed;
    } catch {
      // ignore invalid json during mid-write
    }
  }

  let directive: ControlDirective | null = null;
  if (directiveRaw) {
    try {
      directive = JSON.parse(directiveRaw) as ControlDirective;
    } catch {
      // ignore invalid json
    }
  }

  return { logs, patterns, directive };
}

export async function writeControlDirectiveToLocalDirectory(
  root: LocalDirHandle,
  directive: ControlDirective
): Promise<void> {
  await writeFileAtPath(root, '.claude/control/directive.json', JSON.stringify(directive, null, 2) + '\n');
}

export function normalizeSafeRelPath(raw: string): string {
  const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new Error(`不正なファイルパスです: ${raw}`);
  }
  if (clean === '.git' || clean.startsWith('.git/') || clean.startsWith('.claude/history/')) {
    throw new Error(`保護されたディレクトリは変更できません: ${clean}`);
  }
  return clean;
}

export async function listProjectFilesInLocalDirectory(root: LocalDirHandle): Promise<string[]> {
  const files: string[] = [];
  async function walk(dir: LocalDirHandle, prefix: string, depth: number) {
    if (depth > 5 || files.length >= 250) return;
    for await (const [name, handle] of dir.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') {
        if (IGNORED_DIRS.has(name) || rel === '.claude/history') continue;
        await walk(handle, rel, depth + 1);
      } else {
        files.push(rel);
      }
      if (files.length >= 250) break;
    }
  }
  await walk(root, '', 0);
  return files.sort();
}

export async function readProjectFileFromLocalDirectory(
  root: LocalDirHandle,
  relPath: string
): Promise<string | null> {
  const clean = normalizeSafeRelPath(relPath);
  const text = await readFileAtPath(root, clean);
  return text === null ? null : text.slice(0, 80_000);
}

export async function writeProjectFileToLocalDirectory(
  root: LocalDirHandle,
  relPath: string,
  content: string
): Promise<{ previousContent: string | null; bytesWritten: number }> {
  const clean = normalizeSafeRelPath(relPath);
  if (typeof content !== 'string' || (content.trim().length === 0 && !clean.endsWith('.gitkeep'))) {
    throw new Error(`空のファイル内容 (0KB) は書き込めません: ${clean}`);
  }
  const previousContent = await readFileAtPath(root, clean);
  await writeFileAtPath(root, clean, content);

  // Verify on-disk file size after closing writable stream
  const verifiedText = await readFileAtPath(root, clean);
  const bytesWritten = new TextEncoder().encode(verifiedText ?? '').length;
  if (content.length > 0 && bytesWritten === 0) {
    throw new Error(`ディスク書き込み検証に失敗しました (0 bytes): ${clean}`);
  }
  return { previousContent, bytesWritten };
}

export async function deleteProjectFileInLocalDirectory(
  root: LocalDirHandle,
  relPath: string
): Promise<{ previousContent: string | null }> {
  const clean = normalizeSafeRelPath(relPath);
  const previousContent = await readFileAtPath(root, clean);
  await deleteFileAtPath(root, clean);
  return { previousContent };
}

export async function searchProjectTextInLocalDirectory(
  root: LocalDirHandle,
  query: string
): Promise<Array<{ path: string; line: number; text: string }>> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matches: Array<{ path: string; line: number; text: string }> = [];

  async function walk(dir: LocalDirHandle, prefix: string, depth: number) {
    if (depth > 5 || matches.length >= 25) return;
    for await (const [name, handle] of dir.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') {
        if (IGNORED_DIRS.has(name) || rel === '.claude/history') continue;
        await walk(handle, rel, depth + 1);
      } else {
        try {
          const file = await handle.getFile();
          if (file.size > 100_000) continue;
          const lines = (await file.text()).split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(q)) {
              matches.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 140) });
              if (matches.length >= 25) break;
            }
          }
        } catch {
          // skip binary or unreadable
        }
      }
      if (matches.length >= 25) break;
    }
  }

  await walk(root, '', 0);
  return matches;
}

export async function appendActionLogToLocalDirectory(
  root: LocalDirHandle,
  entry: ActionLogEntry
): Promise<void> {
  const existing = (await readFileAtPath(root, '.claude/logs/actions.jsonl')) || '';
  const line = JSON.stringify(entry) + '\n';
  const next = existing ? (existing.endsWith('\n') ? existing + line : existing + '\n' + line) : line;
  await writeFileAtPath(root, '.claude/logs/actions.jsonl', next);
}

export async function saveRevisionSnapshotToLocalDirectory(
  root: LocalDirHandle,
  snapshot: RevisionSnapshot
): Promise<void> {
  await writeFileAtPath(
    root,
    `.claude/history/${snapshot.revisionId}/manifest.json`,
    JSON.stringify(snapshot, null, 2) + '\n'
  );
}

