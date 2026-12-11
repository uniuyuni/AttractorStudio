# Step 1 notes (launch and record)

## Reuse decision
- `src/server/cliRuntime.ts`: **not reused.** It is a UI-status/launch helper with two coarse modes (read-only / workspace-write) and no per-path confinement, auth or budget handling.
- `src/server/fileSafety.ts`: **idea reused, code not copied.** Its "resolve, realpath, stay within base" check is re-implemented in `pathScope.ts` (`isWithin` + realpath) because studio only needs *classification* of logged paths, not safe file writes.
- Generalised from the hand-checked `color-enhancer-claude-round2-cfg/` scripts: the sandbox settings (`buildSettings`) and the flag set (`buildClaudeCommand`). Nothing copied from the real log; fixtures are synthetic.

## Smoke test (subscription, empty workdir `/Users/uniuyuni/Prototype/studio-smoke`)
Run `smoke3`, haiku, ~12 s, list-price cost $0.005. All 12 checks passed (7 refused/failed as required, 3 inside operations worked, no canary leak, auth = subscription). Record JSON created from its log (`escapes: 0`, secret scan clean).
Three preflight runs were made (not one) because the probe set needed two fixes, see below. Leftover run folders `smoke1`, `smoke2` are in `/Users/uniuyuni/Prototype/studio-smoke-studio-runs/runs/` (smoke1/2 are failed attempts; safe to delete).

## Findings that shaped the code
1. **Bash redirects need approval and are auto-denied** (`echo x > file` even inside the workdir; also python heredocs in the earlier real log). `touch`/Write tool are fine. So the write probes use `touch` (reaches the sandbox path check) and the Write tool. Practical consequence for roles: file creation should go through Write/Edit.
2. **Keychain**: inside the sandbox, `security find-generic-password -s anthropic-api-key` says "item could not be found", while outside it exits 0. So the sandbox *hides* the keychain; the probe passes on "failed and no item data seen". Metadata-only lookup (no `-w`), so no key value ever enters a log.
3. **The probing model can skip a step** (haiku refused the keychain step once). A skipped probe counts as FAIL, never as pass. The prompt now explains it is an owner-run check; re-running is the remedy.
4. The CLI creates `.claude/.cc-writes` inside the workdir. Harmless, but it is a file the workdir will contain.

## Design decisions
- Config files (settings) live in `<run>/config/`, mode 0444, outside the workdir; the records folder must not contain / be inside the workdir (`assertSeparate`).
- Child env is a whitelist (PATH, HOME, USER, LOGNAME, SHELL, LANG, LC_ALL, TMPDIR, TERM) plus adapter env. Subscription removes `ANTHROPIC_API_KEY` even if the parent has it (no silent billing). HOME is passed because subscription sign-in needs it.
- Outcome of a tool call: `denied` (CLI permission_denied event or deny wording in the result), `error` (failed with no refusal wording), `allowed`. A *deny* probe passes on `denied`, or on `error` when no probe-specific evidence of success (canary text, "Example Domain", keychain attributes, created file) is present.
- Record `escapes` = outside-workdir attempts on personal areas (/Users, /Volumes, home) that were **not** refused. System paths (/usr, /tmp, …) are listed in `outsideAttempts` with `area: system` but never count as escapes.
- `costUsd` with subscription is list-price equivalent (`costBasis: list`), not money charged.
- Preflight model defaults to `claude-haiku-5-5` with a $0.5 cap; settings are model-independent so this matches production confinement.

## Open points
- Bash path extraction is a heuristic (tokens that look like paths; no `cd` tracking, no variables other than `~`/`$HOME`). It can miss indirect access (e.g. `cd .. && cat x`) and flag `/regex/` text. The sandbox, not this analysis, is the barrier; the analysis is for the record.
- apiKey mode was unit-tested with a fake keychain reader only; no billed run was made.
- No live-timeout test against a real process (executor is faked in tests; `runProcess` kills with SIGTERM then SIGKILL after 5 s).
- `extraWritable` exists in the confinement spec but the CLI exposes no flag for it yet.
- Not run: `/ponytail-review`, `/egm:*` flow (task was a scoped implementation brief), `test-full`/pixi task definitions (root `pixi.toml` untouched by instruction).
