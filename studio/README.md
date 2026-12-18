# studio — thin facilitator around a real AI-CLI

Starts a real CLI (first: Claude Code) inside a strict confinement, checks the confinement first, and turns the log into a small record JSON. Step 1 = launch and record. Step 2 = an unattended **build → audit → judge** loop (`loop`).

## Use

Needs Node >= 24 (run through pixi from the repo root) and `claude` on PATH.

```bash
cd studio && pixi run --manifest-path ../pixi.toml npm install      # once (typescript only)
pixi run --manifest-path ../pixi.toml node src/cli.ts preflight --workdir DIR [--auth subscription|apiKey]
pixi run --manifest-path ../pixi.toml node src/cli.ts run --role NAME --workdir DIR --prompt-file F --model M \
    [--budget USD] [--timeout SEC] [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
pixi run --manifest-path ../pixi.toml node src/cli.ts loop --workdir DIR --spec spec.md --criteria criteria.json --model M \
    [--build-model M] [--audit-model M] [--auth subscription|apiKey] [--build-auth A] [--audit-auth A] \
    [--max-rounds 3] [--max-cost 15] [--timeout-min 45] [--total-min 270] [--runs-root DIR] [--id ID]   # an existing --id resumes
pixi run --manifest-path ../pixi.toml node src/cli.ts record --log F --workdir DIR --role NAME --out F
pixi run --manifest-path ../pixi.toml node --test test/              # unit tests (no CLI is started)
pixi run --manifest-path ../pixi.toml node_modules/.bin/tsc -p tsconfig.json   # type check
```

- `run` always preflights first with the same settings; a single failed probe means the production CLI is **not** started (exit 2).
- `--auth apiKey` reads keychain service `anthropic-api-key` at launch, passes it by env only, and requires `--budget`. `subscription` strips any API-key variable from the child env.
- Records go to `<workdir>-studio-runs/runs/<id>/` (override with `--runs-root`; must not contain / be inside the workdir): `criteria.md`, `config/settings.json`, `preflight/…`, `rounds/NN-<role>.{jsonl,err,record.json}`. Reuse `--id` for later rounds of one effort.

## The loop (step 2)

`loop` = preflight → builder → commit → snapshot → auditor → check → judge → next round, until **done** or an abort (stalled / limit / regression / audit-invalid / preflight-failed). Done and aborted are never mixed up: see `summary.md` / `summary.json` in the run folder.

- Spec and criteria (`trials/mdtoc/` is an example) are copied into `<run>/loop/`. Criteria format: `criteria.json` (`id`, `text`, `required`, `how` per item). The auditor writes `audit.json` (verdict + non-empty evidence for every id, findings, claim checks, mutation results); an unusable audit is redone once.
- The facilitator (not the CLI) commits the workdir around each round and, for the auditor, exports the round's commit into `<workdir>-studio-snapshots/<id>/…`. The auditor is confined to that snapshot and never sees the original folder or its history. A regression reverts the workdir to the last accepted commit and redoes the round once.
- Judge rules (`src/judge.ts`, pure): regression > done > stalled > limit > progress/flat. Defaults: 3 rounds, $15, 45 min per run, 4.5 h total. Each run's budget flag = what is left of the $15.
- Crash-safe: `<run>/loop/state.json` is saved after every step; run `loop` again with the same `--id` and the next step is derived from it (`nextStep`).

## Layout (`src/`)

| file | role |
|---|---|
| `types.ts`, `adapter.ts` | shared types; `CliAdapter` = command, confinement, budget flags, log parsing |
| `adapters/claude.ts` | the only adapter (Claude Code); `adapters/index.ts` registry |
| `launch.ts`, `exec.ts`, `auth.ts` | write config, build env, spawn with timeout (executor is injectable) |
| `preflight.ts` | probe list, prompt, pure `judgeProbes` |
| `pathScope.ts`, `outcome.ts`, `outsideOps.ts` | out-of-workdir detection, denied/allowed judgement |
| `secrets.ts`, `record.ts`, `recordFile.ts` | key scan (names only), record building, file I/O |
| `runDir.ts`, `run.ts`, `cli.ts` | folder rules, one-role orchestration, entry point |
| `criteria.ts`, `audit.ts`, `judge.ts` | criteria format, audit format + validation, round decision (all pure) |
| `prompts.ts` + `prompts/*.md` | builder (first / later) and auditor templates, `{{var}}` filling |
| `gitOps.ts`, `loopState.ts`, `loop.ts`, `loopDeps.ts`, `summary.ts` | git around the workdir, state + `nextStep`, the loop, real CLI wiring, summary files |

Design notes and open points: `docs/step1-notes.md`, `docs/step2-notes.md`.

## Toolchain outside the work folder

The confinement refuses every read under `/Users`. If the tools a role needs (for example `node`) are installed there, name
that one folder with `--allow-read DIR` (read-only, repeatable; the home folder and its ancestors are rejected) and add
`--require-cmd NAME` so the preflight proves `NAME --version` works inside the confinement. The preflight also proves that
writing into each `--allow-read` folder is refused. Records and `summary.md` list what was allowed. Nothing is allowed by default.

## Ledger and role defaults

Every finished `loop` adds one line to `data/ledger.jsonl` (task, models, limits, prompt version, pass counts per round, cost split, findings, safety). `studio ledger-add --run RUN_DIR` records an older run. Default models and auth per role are in `config/roles.json`; the reasons are in `docs/model-defaults.md`.

## Self-improvement (first form)

`studio improve --run RUN_DIR... --out DIR` gives a confined improver the records of finished runs and the instruction templates (`builder-first.md`, `builder-next.md`, `auditor.md`). It may edit at most two of them and must cite evidence. Mechanical checks (placeholders intact, bounded size, every edit explained, no stray files) and a confined reviewer in a fresh session then accept or reject each changed file. Nothing is applied: `studio improve-apply --out DIR` copies accepted files into `prompts/` for a person to diff, test and commit. The ledger records the prompt version of every run, so the effect of an adopted change can be read from later runs.

## Who sees what (prompts/visibility.json)
One table says which information each step of a round is given: the round's task, the lead's work order, the coder's report, the independent review, the previous version, the earlier findings, the builder's report and so on (item names and meanings in `src/visibility.ts`). The loop asks the table instead of deciding case by case; a run copies the table into `loop/visibility.json` at its start and keeps it on resume. `improve` may propose edits to it like any prompt file. What no table can change is fixed in code: every step keeps what it cannot work without, and the reviewer and the auditor are never shown the builders' reasoning (work order, coder report, council decision, the other reviews). The idea comes from Sakana Fugu, whose workflows name, per step, which earlier outputs it may read, and isolate each agent's work so the first one cannot steer the rest.

## Rules and skills (three layers)

Every role prompt is framed with: (1) `rules/fixed.md`, the same for every role and project, changed only by a person; (2) the project rules given with `loop --rules FILE`; (3) the skills named per role in `config/roles.json` (`skills/<name>.md`). The CLIs run with their own settings, memories and skills switched off, so this is the only way such material reaches a role. The versions in force are stored with the run (`loop/context.json`) and in the ledger. The improver can edit the role instructions only; for the other layers it writes `suggestions`, which are shown to the person and never applied.

## Hand-over (STATUS.md)

After every step the facilitator rewrites `STATUS.md` in the work folder (not committed) and in the run folder: where the run stands, each criterion with its verdict and evidence, open findings by severity, decisions (including reverted rounds), changed files, cost so far, and how to continue with or without this system. It is built from the stored state, not written by a model, so it is there even when a run is cut off by a spending limit or a lost connection.

## Review lenses (vendored procedures)

`studio lens --lens code-review --workdir COPY --out DIR` runs the ponytail review procedure on a copy of a project (diff against `.prev/` when present). `studio lens --lens spec-review --workdir COPY --target spec.md --out DIR` runs the EGM Goldfish review of a specification with fresh-context subagents. Both procedures are kept unchanged under `vendor/` with their licences (MIT, Apache-2.0); `vendor/README.md` records source and version. A lens is one confined run that only reports.

## GUI checks in a macOS VM

For apps with windows (the confinement cannot open them, and widening it opens a way out):

1. `scripts/vm-setup.sh` once: Tart into `~/.studio-vm`, a golden macOS 15 VM `studio-gui-base` with no
   network (its own firewall), no host folders, and the screen-recording grant.
2. `scripts/vm-prepare.sh NAME PREP_SCRIPT` once per project: a copy with the app's runtime installed; the
   network is open only while PREP_SCRIPT runs.
3. `studio loop ... --vm NAME --vm-note "what is in it"`: the build and audit roles each get a throwaway copy
   and the helper `.studio-vm/vm` (sync, run, shot, ui, click, type, key ...). Requests go through files in
   the workdir to a broker outside the sandbox (`src/vm.ts`), which only does those actions.
4. `scripts/vm-smoke.sh NAME APP_DIR OUT_DIR` tries the whole path without a model.
