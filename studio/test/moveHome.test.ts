import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { moveHome, moveIfNeeded, moveNeeded, stillRunning, type OldPlaces } from '../src/moveHome.ts';
import { listProjects, readState } from '../src/projects.ts';

const put = (f: string, text: string, mode = 0o644) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); };
/** The old places as they are on a Mac in use. */
function mac(): { old: OldPlaces; home: string } {
  const u = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'move-')));
  const p = path.join(u, 'Prototype/AttractorStudio/projects');
  const old: OldPlaces = { projects: p, vmLogs: path.join(u, 'Prototype/AttractorStudio/vm-logs'), data: path.join(u, 'repo/data'), vm: path.join(u, '.studio-vm') };
  const rr = path.join(p, 'app-studio-runs');
  put(path.join(p, 'skills/tidy/SKILL.md'), 's'); put(path.join(p, 'skills/tidy.studio.json'), '{"approvedHash":"h"}');
  put(path.join(p, 'studio-roles.json'), '{}'); put(path.join(p, 'studio-instructions.md'), 'be brief'); put(path.join(p, 'guidance/openai.md'), 'g'); put(path.join(p, 'guidance/openai.log'), 'l');
  put(path.join(p, 'app/main.swift'), 'code');
  put(path.join(rr, 'project.json'), JSON.stringify({ schema: 1, name: 'app', createdAt: 't', workdir: path.join(p, 'app'), runsRoot: rr, options: {} }));
  put(path.join(rr, 'runs/app-1/loop/state.json'), JSON.stringify({ final: null, costUsd: 1, passHistory: [], attempts: [{ round: 1, runs: [], snapshotDir: path.join(p, 'app-studio-snapshots/app-1/r1') }],
    config: { workdir: path.join(p, 'app'), snapshotsRoot: path.join(p, 'app-studio-snapshots'), limits: { maxCostUsd: 5 } } }));
  put(path.join(rr, 'runs/app-1/rounds/01-build.jsonl'), `{"cwd":"${rr}"}\n`);
  put(path.join(rr, 'vm-cache/build/x.o'), 'o'); put(path.join(p, 'app-studio-snapshots/app-1/r1/main.swift'), 'code');
  fs.symlinkSync('main.swift', path.join(p, 'app-studio-snapshots/app-1/r1/link'));
  put(path.join(old.data, 'ledger.jsonl'), '{}\n'); put(path.join(old.vm, 'id_ed25519'), 'key', 0o600); put(path.join(old.vm, 'tart-2.43.0/tart.app/Contents/MacOS/tart'), 'bin', 0o755);
  const home = path.join(u, '.attractorstudio');
  put(path.join(home, 'usage.json'), '{}'); put(path.join(home, 'codex/auth.json'), 'signin', 0o600); put(path.join(home, 'models.json'), '{"m":1}');
  return { old, home };
}
const tree = (dir: string): string => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  .map((e) => { const f = path.join(e.parentPath, e.name); return `${path.relative(dir, f)} ${e.isSymbolicLink() ? fs.readlinkSync(f) : fs.readFileSync(f, 'utf8')}`; }).sort().join('\n');

test('everything is copied to its new place and compared; the old places stay as they were', () => {
  const { old, home } = mac(); const before = tree(path.dirname(old.projects)); const vm = tree(old.vm);
  assert.ok(moveNeeded(home, old));
  const m = moveIfNeeded(home, () => {}, old)!;
  assert.deepEqual(m.projects, ['app']);
  fs.rmSync(path.join(old.projects, '引っ越し済み.txt')); // the only thing added
  assert.equal(tree(path.dirname(old.projects)), before); assert.equal(tree(old.vm), vm);

  const at = (f: string) => fs.readFileSync(path.join(home, f), 'utf8');
  assert.equal(at('settings/skills/tidy.studio.json'), '{"approvedHash":"h"}');
  assert.equal(at('settings/instructions.md'), 'be brief'); assert.equal(at('settings/guidance/openai.md'), 'g'); assert.equal(at('settings/models.json'), '{"m":1}');
  assert.ok(!fs.existsSync(path.join(home, 'settings/guidance/openai.log')));
  assert.equal(at('data/ledger.jsonl'), '{}\n'); assert.equal(at('cache/vm/app/build/x.o'), 'o'); assert.equal(at('cache/usage.json'), '{}');
  assert.equal(at('secrets/codex/auth.json'), 'signin'); assert.equal(at('secrets/.gitignore'), '*\n');
  assert.equal(fs.statSync(path.join(home, 'secrets/vm/id_ed25519')).mode & 0o777, 0o600); assert.equal(fs.statSync(path.join(home, 'secrets')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(home, 'tools/tart-2.43.0/tart.app/Contents/MacOS/tart')).mode & 0o777, 0o755);
  assert.ok(!fs.existsSync(path.join(home, 'codex')) && !fs.existsSync(path.join(home, '.moving')));

  // The project works from there: its own folder is where it was, and a run cut off half way finds its copies.
  const [p] = listProjects(home);
  assert.equal(p!.workdir, path.join(old.projects, 'app')); assert.equal(p!.project!.runsRoot, path.join(home, 'projects/app'));
  const s = readState(path.join(home, 'projects/app/runs/app-1'))!;
  assert.equal(s.config.snapshotsRoot, path.join(home, 'cache/snapshots/app'));
  assert.equal(fs.readFileSync(path.join(s.attempts[0]!.snapshotDir!, 'link'), 'utf8'), 'code');
  assert.match(at('projects/app/runs/app-1/rounds/01-build.jsonl'), /app-studio-runs/, 'what a role did is kept as it was written');

  assert.equal(moveIfNeeded(home, () => {}, old), null, 'once only');
});

test('no move while something runs, over something that is there, or after a copy that differs; a compared one goes on', () => {
  const { old, home } = mac();
  put(path.join(old.projects, 'app-studio-runs/runs/app-1/gui.json'), JSON.stringify({ pid: process.pid }));
  const running = stillRunning(old, () => true);
  assert.deepEqual(running, ['app-studio-runs/runs/app-1/gui.json']);
  assert.deepEqual(stillRunning(old), [], 'the number belongs to a program that is not the studio');
  assert.throws(() => moveHome(home, old, () => {}, running), /まだ動いている/);
  assert.ok(!fs.existsSync(path.join(home, 'projects')));

  put(path.join(home, 'projects/app/project.json'), '{}');
  assert.throws(() => moveHome(home, old), /もう同じ名前のものがあります.*projects\/app\/project\.json/);
  assert.equal(fs.readFileSync(path.join(home, 'projects/app/project.json'), 'utf8'), '{}');
  fs.rmSync(path.join(home, 'projects'), { recursive: true });

  // Changed between the copy and the comparison: nothing is put in place.
  assert.throws(() => moveHome(home, old, (l) => { if (/照合/.test(l)) fs.writeFileSync(path.join(old.data, 'ledger.jsonl'), 'more\n'); }), /元と合いません/);
  assert.ok(!fs.existsSync(path.join(home, 'data')) && moveNeeded(home, old));

  // Cut off while putting in place: the next start finishes it.
  const real = fs.renameSync; let n = 0;
  fs.renameSync = ((a: string, b: string) => { if (++n === 4) throw new Error('power cut'); real(a, b); }) as typeof fs.renameSync;
  try { assert.throws(() => moveHome(home, old), /power cut/); } finally { fs.renameSync = real; }
  assert.ok(moveNeeded(home, old));
  moveHome(home, old);
  assert.equal(listProjects(home).length, 1); assert.equal(fs.readFileSync(path.join(home, 'settings/instructions.md'), 'utf8'), 'be brief');
});
