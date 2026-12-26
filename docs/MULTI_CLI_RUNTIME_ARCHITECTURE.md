# AttractorStudio: Multi-CLI Runtime Architecture

> Status: architecture reset / implementation plan  
> Base: `fix/explicit-completion-review`  
> Working branch: `feat/multi-cli-runtime-foundation`

## 1. Product intent

AttractorStudio is a local-first control plane for coordinating installed AI coding CLIs. It is not primarily an API-provider/model selector and must not simulate a coding CLI by asking a hosted model API to imitate it.

The application should let the user choose and coordinate tools that are already installed and authenticated on the user's machine, initially:

- Codex CLI
- Claude Code CLI
- Antigravity CLI (`agy`)
- OpenCode CLI

The exact supported commands, non-interactive modes, JSON/event output, authentication checks, and permission controls must be verified against each tool's current official documentation before implementing each adapter.

The application should preserve each CLI's own account, configuration, model selection, permissions, skills, hooks, and project instruction conventions wherever possible. A shared orchestration layer may coordinate tasks, but it must not erase client-specific behavior.

## 2. Product value

The app's value is higher-level coordination and governance, not wrapping a single model API:

- Decide which CLI/agent should perform each task.
- Run independent design/review or competing hypotheses when useful.
- Hand off implementation and review between different CLIs.
- Preserve task context, decisions, constraints, and execution history.
- Manage shared and client-specific instructions without forcing a single vendor's file format.
- Make permissions, working directory, changes, failures, and costs/usage visible to the human.
- Learn from project outcomes and improve repeatable workflows without silently changing the user's goals or constraints.

The user remains the final authority. No autonomous agent may silently broaden scope, delete unrelated files, or weaken safety constraints.

## 3. Current implementation audit

Audited branch: `fix/explicit-completion-review`.

### Confirmed

- `server.ts` uses `@google/genai` and `GEMINI_API_KEY` for hosted Gemini API calls.
- `/api/agent/step` asks Gemini to choose simulated actions such as `read_file`, `write_file`, `delete_file`, `review`, and `finish`.
- The source comment explicitly calls this a "Gemini Autonomous Agent Step (Claude Code replacement when rate-limited)".
- `src/types.ts` and the UI are heavily shaped around Claude-specific artifacts such as `CLAUDE.md`, `.claude/settings.json`, agents, hooks, and MCP.
- The current project has file inspection/deploy/history/rollback operations.

### Not found in audited source

- No process spawning via `child_process`, `spawn`, or `execFile`.
- No adapters invoking Codex CLI, Claude Code CLI, Antigravity CLI, or OpenCode CLI.
- No CLI discovery/health checks, executable path configuration, CLI selection, process lifecycle, cancellation, or CLI-native event parsing.
- No genuine multi-CLI task handoff or coordination runtime.

Conclusion: the current Gemini API agent is a separate feature/prototype, not a multi-CLI runtime. It must not be treated as equivalent to invoking the user's installed CLI tools.

## 4. Target architecture

### 4.1 Local runtime

A local Node.js backend owns process execution. The browser UI never launches shell commands directly.

Responsibilities:

- Discover supported CLI executables using safe, platform-aware lookup.
- Report installed/version/authentication status where reliably detectable.
- Launch only registered adapters.
- Use argument arrays and `shell: false`; never concatenate user input into a shell command.
- Set an explicit working directory and sanitized environment.
- Stream stdout/stderr and structured events to the UI.
- Track PID, start/end time, exit code, signal, cancellation, and execution status.
- Enforce timeouts and concurrency limits.
- Keep secrets out of logs and UI payloads.

### 4.2 Adapter contract

Each CLI adapter should expose:

- Stable provider ID and display name.
- Executable candidates and version probe.
- Authentication/status probe (only if supported reliably).
- Capability flags: non-interactive execution, structured output, session resume, approval controls, cancellation.
- Argument builder for a task request.
- Output parser that normalizes events without discarding raw output.
- Documentation references and adapter-specific limitations.

Do not assume that every CLI has equivalent flags or semantics. The common contract must expose differences rather than hide them.

### 4.3 Execution modes

Separate two modes:

1. **Non-interactive task mode**: suitable for orchestration, with explicit prompt, working directory, permissions, and captured output.
2. **Interactive terminal mode**: full native CLI experience. This requires a PTY-capable backend and should be a later phase; ordinary child-process pipes are not a substitute for a terminal.

Do not claim full interactive CLI support until PTY behavior, resize, input, signals, and terminal rendering are implemented and tested.

### 4.4 Orchestration

The orchestrator should operate on explicit task records, not synthetic agent personalities:

- Task goal and acceptance criteria.
- Assigned CLI adapter.
- Working directory and scope.
- Context/handoff package.
- Permission profile.
- Dependencies and predecessor results.
- Execution ID and normalized/raw output.
- Review outcome and human approval state.

A multi-agent workflow is a directed task graph. Examples include independent design reviews, implementation by one CLI followed by review from another, or a human-approved handoff. Parallelism is opt-in and bounded.

### 4.5 Project instructions

Do not make Claude Code's file layout the universal source of truth.

Support a neutral project-level orchestration manifest for AttractorStudio-owned metadata, while respecting native files such as:

- `AGENTS.md` for Codex-compatible instructions.
- `CLAUDE.md` / `.claude/` for Claude Code.
- Antigravity CLI settings and project instruction conventions where applicable.
- OpenCode's supported project configuration and instruction conventions.

The exact conventions must be verified from official docs. Shared instructions should be generated or linked only when the user explicitly requests it, with diffs and backups.

## 5. Safety requirements

These are release-blocking requirements for the runtime:

- No shell interpolation; use `spawn(executable, args, { shell: false })`.
- Executable names are selected from a fixed adapter registry; custom executable paths require explicit user configuration.
- Validate and canonicalize the working directory.
- Never execute a task outside the selected workspace unless the user explicitly authorizes it.
- Default to each CLI's conservative permission/approval mode; never silently enable bypass/YOLO permissions.
- Destructive actions require explicit approval or an explicitly configured policy.
- Bound output size, execution time, concurrency, and retained logs.
- Redact API keys, tokens, and credential-like values from logs.
- Record command metadata and execution outcome, but never persist secrets.
- Cancellation must terminate the process tree where supported and record whether termination succeeded.
- A failed/partial write must not be reported as success.
- File writes should use validated temporary files and atomic replacement where supported; retain pre-change content and verify resulting size/hash.
- Do not delete or overwrite zero-byte/near-empty files without an explicit, auditable reason and approval.
- Keep a recoverable snapshot before bulk deployment/rollback.

## 6. Delivery plan

### Phase 0 — Architecture and compatibility research
- Verify official CLI invocation, print/non-interactive mode, structured output, auth/status checks, approval controls, and session handling for each CLI.
- Decide minimum Node version and macOS support.
- Record unsupported capabilities explicitly.

### Phase 1 — Runtime foundation
- Add typed adapter registry and CLI discovery.
- Add safe process supervisor with timeout, cancellation, bounded output, and lifecycle events.
- Add backend tests using fake executables; tests must not require real CLI credentials.
- Add a read-only CLI status panel.

### Phase 2 — First real adapter
- Implement one CLI adapter end-to-end, selected after compatibility research.
- Support one task, one working directory, captured output, exit status, and cancellation.
- Do not remove the existing Gemini API experiment yet; clearly label it as a separate API-based feature.

### Phase 3 — Additional adapters and UI
- Add remaining CLI adapters one by one.
- Show provider, executable, version, status, task, working directory, permission profile, output, and result.
- Add user-controlled selection and handoff.

### Phase 4 — Multi-CLI orchestration
- Add task graph, review/implementation handoffs, bounded parallel runs, human checkpoints, and durable execution history.
- Add shared context packaging and project-specific native instruction handling.

### Phase 5 — File safety and quality gates
- Harden local and server-side writes, snapshots, rollback, and audit logs.
- Add CI typecheck/build/tests and a documented local verification workflow.

## 7. Explicit non-goals

- Replacing installed CLI tools with a hosted Gemini API agent.
- Pretending all CLIs support the same flags, permissions, output format, or interaction model.
- Requiring a paid API key just to invoke a CLI that the user has already installed and authenticated.
- Silently installing tools, changing their global configuration, or changing user permissions.
- Automatically merging pull requests or applying destructive project-wide changes without approval.

## 8. Acceptance criteria for the first usable milestone

- App reports which supported CLIs are installed and their detected versions.
- A user can choose one installed CLI and run a non-interactive task against a selected local workspace.
- The exact executable and arguments are adapter-generated and inspectable.
- The app streams output and records exit code, duration, and cancellation state.
- No API key is required for CLI execution.
- No shell is used to construct or execute the command.
- Fake-executable tests cover success, failure, timeout, cancellation, oversized output, and missing executable.
- Existing project files are not modified merely by opening the CLI status panel.


## 9. Verified CLI compatibility notes (2026-12-08)

The current implementation exposes execution for Codex, Claude Code, and Antigravity CLI (`agy`). OpenCode is detected but remains disabled until its non-interactive permission behavior is integrated safely.

| CLI | Verified non-interactive entry point | Structured output | Safe mode used by current adapter | Current app support |
|---|---|---|---|---|
| Codex CLI | `codex exec` | `--json` JSONL events | `--sandbox read-only` by default; explicit opt-in `workspace-write` | Detect + execute |
| Claude Code | `claude -p` | `--output-format stream-json` (with `--verbose`) | `--permission-mode plan` by default; explicit opt-in `acceptEdits` | Detect + execute |
| Antigravity CLI | `agy -p` | `--output-format stream-json` | `--mode plan` by default; explicit opt-in `--mode accept-edits` | Detect + execute |
| OpenCode | `opencode run` | `--format json` | Not enabled | Detect only |

### Adapter-specific cautions

- Codex documents `codex exec` for non-interactive runs, JSONL events through `--json`, and explicit sandbox modes. The adapter defaults to read-only; a separate user checkbox opts into `workspace-write`. It never enables `--yolo`.
- Claude Code documents print mode, stream-json output, and permission modes. The adapter defaults to `plan`; a separate user checkbox opts into `acceptEdits`, not `bypassPermissions`. Authentication can be queried with `claude auth status`, but the app does not currently run this probe.
- Antigravity CLI documents `agy -p` headless execution and NDJSON `stream-json` output. Since v1.5.7, headless mode may default to `auto`; AttractorStudio therefore pins `--mode plan` by default and uses `--mode accept-edits` only after explicit user opt-in. It never uses `--dangerously-skip-permissions`.
- OpenCode documents `opencode run --format json`. Its `--auto` flag auto-approves permissions and is explicitly not used. The app defers execution until a reliable restrictive mode can be selected and verified.

### Official references

- Codex CLI: https://learn.chatgpt.com/docs/non-interactive-mode and https://learn.chatgpt.com/docs/developer-commands
- Claude Code CLI: https://code.claude.com/docs/en/cli-reference
- Antigravity CLI headless mode: https://antigravity.google/docs/cli/headless/
- Antigravity CLI reference: https://antigravity.google/docs/cli/reference/
- OpenCode CLI: https://opencode.ai/docs/cli/ and https://opencode.ai/docs/cli/commands/

## 10. Implementation status

- [x] Separate feature branch created.
- [x] Architecture reset documented.
- [x] Local CLI discovery and version probing.
- [x] Safe process launch using an adapter registry and `shell: false`.
- [x] Loopback-only API guard for process execution.
- [x] Streaming stdout/stderr, bounded output, timeout, and cancellation.
- [x] Codex read-only adapter and explicit workspace-write opt-in.
- [x] Claude Code plan-mode adapter and explicit acceptEdits opt-in.
- [x] Antigravity CLI detection and headless execution (explicit plan/accept-edits modes).
- [x] UI for CLI discovery and a single-task runner.
- [x] Initial process-supervisor tests and CI workflow.
- [ ] Execute and fix CI checks (GitHub Actions runs are currently queued; no result available yet).
- [ ] Add explicit CLI authentication diagnostics.
- [ ] Add OpenCode restrictive execution adapter.
- [ ] Add PTY-backed interactive sessions.
- [ ] Add multi-CLI task graph and handoff/review workflow.
- [x] Use atomic replacement and staged/final byte-size verification for server-side workspace writes.
- [x] Automatically restore pre-deployment contents if a multi-file server or local deployment fails partway; remove the misleading success snapshot after a successful restore.
- [x] Reject empty/duplicate deployment entries and protect workspace paths from symlink escapes.
- [x] Validate local-folder deployments before writing; the File System Access API commits writes on stream close.
- [ ] Add persistent per-file operation audit records and stronger rollback validation.
