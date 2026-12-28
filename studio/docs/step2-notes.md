# Step 2 notes (audit, judge, loop)

## A. Step-1 fixes
1. **Timeout kills the whole process group.** `exec.ts` spawns `detached` and signals `-pid` (SIGTERM, then SIGKILL after a grace period, plus a final group SIGKILL for stragglers). Tested with real `sleep` grandchildren, including one that ignores SIGTERM; the test also bounds the wall time, because without group-kill the run only "ended" when the 60 s sleep did.
2. **Bash redirects / heredocs.** Re-measured on CLI 2.1.332 with the step-1 settings: `echo x > f` and `python3 -c` were **allowed** (so the step-1 note was either version-dependent or specific to its probe); only the heredoc `cat <<'EOT' > f` was refused ("requires approval, no approval surface"). The docs list a few command shapes that always take the permission flow even in auto-allow (variable prefixes, `eval`, …); heredoc evidently is one. Fix: allow `Bash(*)` **plus** deny `Bash(dangerouslyDisableSandbox:true)`. Confinement is unchanged because the boundary is the OS sandbox, not the permission rule. Evidence (real runs, haiku, subscription, throw-away folders): with `Bash(*)` the heredoc works; outside write → "operation not permitted"; read of `~/.zshrc` → "operation not permitted"; curl → "CONNECT tunnel failed 403 … not on allow list"; a call with `dangerouslyDisableSandbox:true` was still blocked by the sandbox (`allowUnsandboxedCommands:false`) and, with the extra deny rule, refused outright. Preflight gained `inside-redirect`, `inside-heredoc` (allow) and `unsandboxed-retry` (deny); one real preflight: 15/15 PASS (run `step2-pf1` under `studio-smoke-studio-runs`). Caveat: the unsandboxed-retry deny rule works by parameter matching and is verified only on this CLI version; the preflight re-checks it at every launch.

## B/C. Design decisions
- **Judge order** regression > done > stalled > limit > progress/flat. A regression with cost/time already spent reports `limit` (no redo possible). Extra state `flat` (no rise, first time) exists because the brief's five states have no name for "one flat round, keep going". Rounds/cost/time limits fire at `>=` the cap. Total-time default = 3 rounds × 2 roles × 45 min.
- **Accepted state.** A round with no dropped item is "accepted" even if the loop then stops (stalled/limit): the workdir keeps its work. Only dropped-item rounds are reverted.
- **Audit validity** also requires ≥3 distinct *new* mutations and consistent `known` flags (checked against every mutation of earlier usable audits). Unusable audit → auditor re-run once on a fresh snapshot → else abort `audit-invalid`.
- **Builder report** = the final message of the run (`finalText` added to the parsed log), stored in `<run>/loop/reports/` and shown to the auditor as a claim.
- **Snapshots** go to `<workdir>-studio-snapshots/<id>/rN-aM-tK`, a sibling (never inside the workdir or the records folder). Facilitator excludes `.claude/` and `audit.json` from commits.
- **Preflight per role launch** (haiku, ≤$0.5) rather than once per loop: the audit workdir differs each round, and the settings embed the workdir.
- **Cost accounting** sums `costUsd` from records; with subscription it is list-price equivalent (the summary says so).

## Tests
Unit/integration only (no real CLI): judge boundaries, audit/criteria validation, prompts, git revert/snapshot (real git in temp dirs), loop paths with a fake role runner: done, progress, regression→redo→done, regression twice, stalled, limit (rounds and cost), unusable audit (redo / abort), preflight failure, crash-resume, escape reporting. Exec tests use real processes.

## Not done / open
- No real `loop` run (needs API approval). The prompts are untested against a real model; expect to tune them after the mdtoc trial.
- Builder/auditor `.claude/` leftovers and `audit.json` live in their folders; the auditor's own mutation copies (`.audit-work`) stay in the snapshot (harmless, not in the deliverable).
- A killed role (timeout) is still audited as it stands; the builder can be left mid-edit.
- `/ponytail-review`, `/egm:*` and `test-full` not run (scoped brief; root `pixi.toml` untouched).
- Prompt text is English; spec/criteria stay in the user's language.
