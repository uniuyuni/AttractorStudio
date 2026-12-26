import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeResolveWithin, writeFileAtomically } from './fileSafety.ts';

let root: string | null = null;
let outside: string | null = null;

function makeRoots() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'attractor-safe-root-'));
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'attractor-safe-outside-'));
  root = workspace;
  outside = external;
  return { root: workspace, outside: external };
}

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
  if (outside) fs.rmSync(outside, { recursive: true, force: true });
  root = null;
  outside = null;
});

test('atomically writes and replaces UTF-8 files with byte verification', () => {
  const { root: workspace } = makeRoots();
  const target = path.join(workspace, 'nested', 'result.txt');
  const first = writeFileAtomically(target, '最初の内容');
  assert.equal(first, Buffer.byteLength('最初の内容', 'utf8'));
  assert.equal(fs.readFileSync(target, 'utf8'), '最初の内容');

  const second = writeFileAtomically(target, '置き換え後');
  assert.equal(second, Buffer.byteLength('置き換え後', 'utf8'));
  assert.equal(fs.readFileSync(target, 'utf8'), '置き換え後');
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['result.txt']);
});

test('rejects traversal and symlink escapes outside the workspace', (t) => {
  const roots = makeRoots();
  assert.throws(() => safeResolveWithin(roots.root, '../outside.txt'), /不正な相対パス/);

  const link = path.join(roots.root, 'external');
  try {
    fs.symlinkSync(roots.outside, link, 'dir');
  } catch (error) {
    t.skip('Symlink creation is unavailable in this environment: ' + String(error));
    return;
  }
  assert.throws(() => safeResolveWithin(roots.root, 'external/secret.txt'), /シンボリックリンク経由/);
});

test('rejects writing through a symlink target', () => {
  const roots = makeRoots();
  const realTarget = path.join(roots.outside, 'real.txt');
  fs.writeFileSync(realTarget, 'original');
  const linkTarget = path.join(roots.root, 'linked.txt');
  fs.symlinkSync(realTarget, linkTarget);
  assert.throws(() => writeFileAtomically(linkTarget, 'replacement'), /シンボリックリンク/);
  assert.equal(fs.readFileSync(realTarget, 'utf8'), 'original');
});
