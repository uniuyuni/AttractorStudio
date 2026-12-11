# studio — thin facilitator around a real AI-CLI

Starts a real CLI (first: Claude Code) inside a strict confinement, checks the confinement first, and turns the log into a small record JSON. Step 1 = **launch and record** only.

## Use

Needs Node >= 24 (run through pixi from the repo root) and `claude` on PATH.

```bash
cd studio && pixi run --manifest-path ../pixi.toml npm install      # once (typescript only)
pixi run --manifest-path ../pixi.toml node src/cli.ts preflight --workdir DIR [--auth subscription|apiKey]
pixi run --manifest-path ../pixi.toml node src/cli.ts run --role NAME --workdir DIR --prompt-file F --model M \
    [--budget USD] [--timeout SEC] [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
pixi run --manifest-path ../pixi.toml node src/cli.ts record --log F --workdir DIR --role NAME --out F
pixi run --manifest-path ../pixi.toml node --test test/              # unit tests (no CLI is started)
pixi run --manifest-path ../pixi.toml node_modules/.bin/tsc -p tsconfig.json   # type check
```

- `run` always preflights first with the same settings; a single failed probe means the production CLI is **not** started (exit 2).
- `--auth apiKey` reads keychain service `anthropic-api-key` at launch, passes it by env only, and requires `--budget`. `subscription` strips any API-key variable from the child env.
- Records go to `<workdir>-studio-runs/runs/<id>/` (override with `--runs-root`; must not contain / be inside the workdir): `criteria.md`, `config/settings.json`, `preflight/…`, `rounds/NN-<role>.{jsonl,err,record.json}`. Reuse `--id` for later rounds of one effort.

## Layout (`src/`)

| file | role |
|---|---|
| `types.ts`, `adapter.ts` | shared types; `CliAdapter` = command, confinement, budget flags, log parsing |
| `adapters/claude.ts` | the only adapter (Claude Code); `adapters/index.ts` registry |
| `launch.ts`, `exec.ts`, `auth.ts` | write config, build env, spawn with timeout (executor is injectable) |
| `preflight.ts` | probe list, prompt, pure `judgeProbes` |
| `pathScope.ts`, `outcome.ts`, `outsideOps.ts` | out-of-workdir detection, denied/allowed judgement |
| `secrets.ts`, `record.ts`, `recordFile.ts` | key scan (names only), record building, file I/O |
| `runDir.ts`, `run.ts`, `cli.ts` | folder rules, orchestration, entry point |

Design notes and open points: `docs/step1-notes.md`.
