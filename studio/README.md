# studio — thin facilitator around a real AI-CLI

Starts a real CLI (first: Claude Code) inside a strict confinement, checks the confinement first, and turns the log into a small record JSON. Step 1 = launch and record. Step 2 = an unattended **build → audit → judge** loop (`loop`).

## Use

Needs Node >= 24 (run through pixi from the repo root) and `claude` on PATH.

A project written for Node whose roles would find no Node (this Mac's is in the closed home folder) shows a card that opens that
one folder read-only. Key-shaped test data that was committed before a run started is not taken for a leaked key,
nor is one that a test makes in the scratch folder (`.studio-tmp`); a real key given to the CLI always stops the run.
The studio clears that folder itself (`src/scratch.ts`): before each role, and when a run ends; only the caches of the
tool sets stay, and after a safety stop what the role left stays until the run goes on.

```bash
cd studio && pixi run --manifest-path ../pixi.toml npm install      # once (typescript only)
pixi run --manifest-path ../pixi.toml node src/cli.ts preflight --workdir DIR [--auth subscription|apiKey]
pixi run --manifest-path ../pixi.toml node src/cli.ts run --role NAME --workdir DIR --prompt-file F --model M \
    [--budget USD] [--timeout SEC] [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
pixi run --manifest-path ../pixi.toml node src/cli.ts loop --workdir DIR --spec spec.md --criteria criteria.json --model M \
    [--build-model M] [--audit-model M] [--auth subscription|apiKey] [--build-auth A] [--audit-auth A] \
    [--max-rounds 3] [--max-cost 15] [--timeout-min 45] [--total-min 270] [--runs-root DIR] [--id ID]   # an existing --id resumes
pixi run --manifest-path ../pixi.toml node src/cli.ts loop ... --playbook quick-fix --request request.md   # a small change to existing code
pixi run --manifest-path ../pixi.toml node src/cli.ts dispatch --project RUNS_ROOT [--request F] [--max-cost USD]  # propose a team (GUI projects)
pixi run --manifest-path ../pixi.toml node src/cli.ts record --log F --workdir DIR --role NAME --out F
pixi run --manifest-path ../pixi.toml node --test test/              # unit tests (no CLI is started; set STUDIO_HOME to an empty folder, as `npm test` does)
pixi run --manifest-path ../pixi.toml node_modules/.bin/tsc -p tsconfig.json   # type check
```

- `run` always preflights first with the same settings; a single failed probe means the production CLI is **not** started (exit 2).
- `--auth apiKey` reads keychain service `anthropic-api-key` at launch, passes it by env only, and requires `--budget`. `subscription` strips any API-key variable from the child env.
- Records go to `<workdir>-studio-runs/runs/<id>/` (started from the GUI: `projects/<name>/runs/<id>/` in the studio folder, see below; override with `--runs-root`; must not contain / be inside the workdir): `criteria.md`, `config/settings.json`, `preflight/…`, `rounds/NN-<role>.{jsonl,err,record.json}`. Reuse `--id` for later rounds of one effort.

## Where things are kept (`src/places.ts`)

One folder, `~/.attractorstudio` (`serve --root DIR` or `STUDIO_HOME` for another):

| folder | what | |
|---|---|---|
| `settings/` | the person's skills, rules, rule samples, instructions, models | back up; may be a git repository |
| `projects/<name>/` | one project's settings, inputs and run records | back up |
| `data/` | lessons over all projects, the ledger | back up |
| `cache/` | copies for the roles, VM build output, logs | may be deleted while nothing runs |
| `archives/` | projects taken out of the studio, one compressed file each (`src/archive.ts`; restored on the page アーカイブ) | back up |
| `tools/`, `secrets/` | Tart, the skill checker; Codex sign-in, the VM key | can be made again; `secrets/` never into git |

A new project's own folder is `~/Projects/<name>` unless the person names one (`DIR/work/<name>` with another studio folder).
Do not make `~/.attractorstudio` itself a git repository: the copies in `cache/` would then lie inside it, and the roles' searches would follow its ignore rules.
The first `serve` moves what older versions kept elsewhere (`src/moveHome.ts`): copy, compare, then use; the originals stay.

## The loop (step 2)

`loop` = preflight → builder → commit → snapshot → auditor → check → judge → next round, until **done** or an abort (stalled / limit / regression / audit-invalid / preflight-failed). Done and aborted are never mixed up: see `summary.md` / `summary.json` in the run folder.

- Spec and criteria (`trials/mdtoc/` is an example) are copied into `<run>/loop/`. Criteria format: `criteria.json` (`id`, `text`, `required`, `how` per item). The auditor writes `audit.json` (verdict + non-empty evidence for every id, findings, claim checks, mutation results); an unusable audit is redone once.
- The facilitator (not the CLI) commits the workdir around each round and, for the auditor, exports the round's commit into the studio folder's `cache/snapshots/…/<id>/`. The auditor is confined to that snapshot and never sees the original folder or its history. A regression reverts the workdir to the last accepted commit and redoes the round once.
- Judge rules (`src/judge.ts`, pure): regression > done > stalled > limit > progress/flat. Defaults: 3 rounds, $15, 45 min per run, 4.5 h total. Each run's budget flag = what is left of the $15.
- A role that seems to have reached outside its folder: when that is only read out of its shell text, its work is thrown away (kept under `refs/studio/kept/`), the folder goes back to what it was before the role, and the role starts afresh behind a new preflight, at most twice per attempt. A file tool outside the folder, a leaked secret, or a third time stops the run (`safety`).
- A role that ran out of time gets twice as long the next time in the same attempt. After `audit-invalid` the same `--id` takes the audit up again.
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
| `catalog.ts` + `catalog/` | the role catalog and the playbooks, with their checks |
| `dispatch.ts`, `dispatchRun.ts` | the dispatcher's prompt, the team check and cost estimate, one confined dispatcher run |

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

## Playbooks, the role catalog and the dispatcher
`catalog/roles/*.json` describes every role once: its purpose, what it sees (a step of the visibility table), its prompts, its output, its permissions (files: work folder, a copy, or an empty folder of its own; network: none or web reading; the VM), when it is done, and its default model. `catalog/playbooks/*.json` lists the ways of running a job and the roles each one uses. Active now: `build` (the loop above) and `quick-fix` (one builder with the coder model and the auditor, two rounds, needs a written request; it moves to `build` by itself when more than 8 files changed or a round made no progress). Planned, not usable yet: `define` (AI drafts the requirements, then the person refines them in the GUI), `research` (a web researcher with no shell, no code and no specification, plus a prober in a throwaway copy without network), `diagnose`. Planned roles cannot appear in an active playbook, a role with web access must work in its own empty folder, every active playbook has the auditor, and only a person may send a run back to the specification; `loadCatalog` refuses a catalog that breaks these.

The dispatcher (`studio dispatch`, or the GUI's "今回の進め方" card) reads the specification, the request, the names of the files in the work folder and the project's last runs in the ledger, and writes `team.json`: playbook, models (only configured ones), reviews, council, rounds, and its reasons. It runs confined in an empty folder with a $0.60 budget. The proposal is checked (`checkTeam`), priced from earlier runs (`estimateUsd`), and shown; it is used only when the person ticks it and presses start, and only if the request has not changed since. A run records its playbook and every switch in its state and in the ledger. Rules of thumb for the choice are in `prompts/selection.md` (letting `improve` edit it, the switch limits and the catalog is a later step).

## After a run, the project chat, imports and VMs (GUI)

- **Why it stopped** (`src/explain.ts`): every stopped run shows the reason in Japanese, each failed preflight probe by name, and the buttons that help (re-check safety, resume, preflight only, settings). A run that ended at its cost or time limit can be given a higher cap (two presses; `--max-cost` with the same `--id`): it goes on where it stopped, with the reviews and audits still owed.
- **Next runs** (`src/nextRun.ts`): one shape `{playbook, title, request, maxCostUsd}` from three places: the candidates after a run (what the audit left open, a check, tests, a diagnosis), the concierge's proposal, or the person's own choice. Each is checked against what the project can start and starts with two presses (the cap is the approval).
- **Fixing what a review found** (`src/fixChain.ts`): the findings the person chose are fixed in groups of up to five, worst first and the same file together, each group a `quick-fix` run on top of the one before (`<review>-fix`, `<review>-fix-2`, ...), with one cap and, with the own-branch option, one branch for all. A group that is not fully fixed does not stop the rest; a safety stop, a question, unaudited changes or the cap does, and the same button goes on from there.
- **Leaving the way to the builder** (`--playbook auto`, 「おまかせ」): the specification, the criteria, the confinement, the caps, the auditor and the judge are those of every playbook; the builder is one role on the lead's model, and its prompts (`prompts/builder-auto-*.md`) say that planning, order and splitting are its own decision and give the usual way as reference only. Its report starts with `### Approach` (in Japanese), kept per attempt in the state, shown on the result report and written to the ledger (`config.approach`, `approachNotes`) to compare with `build`. The dispatcher and the concierge do not propose it: the person picks it.
- **Usage scenarios no builder sees** (`src/scenarios.ts`; on for `auto`, `--scenarios` for any other playbook that builds, `--scenarios-from FILE` to use those of another run, `--no-scenarios`): before round 1 the scenario writer (`prompts/scenario-writer.md`, the auditor's model, an empty folder holding only the specification and the criteria) writes 3 to 8 concrete situations into `loop/scenarios.json` of the run folder. Only the auditor is given them: `scenarios` is an item of the visibility table that `src/visibility.ts` forbids to every other step. The auditor tries each in every round (`pass`, `fail`, `unverifiable`, `beyond-spec`, `flawed`) and writes a failing one as an ordinary finding in its own words; the results are stored in `loop/scenarios/rN-aM.json`, beside the audit and not in it, because the audit goes back to the builders. The result report shows 「利用場面 n/m」, the run page lists them for the person, and the ledger has `last.scenarios`. A writer that hands back nothing usable is left out and the run goes on the criteria alone.
- **Playbooks for existing code**: `quick-fix`, `refactor`, `add-tests`, `restructure` (spec and criteria in `catalog/specs/`; a file rule `guard` that the studio checks with git before every audit and gives the auditor as criterion G1), `inspect`, `diagnose` (an inspection by the diagnoser). `define` is a draft: the interviewer writes spec and criteria from a wish, the person edits and approves.
- **Whole-project review** (`review`, `src/review.ts`): five reviewers, one per subject (code, error handling, tests, type design, comments), read a fresh copy of the project each, all at once, using the agent texts of Anthropic's PR Review Toolkit (`vendor/pr-review-toolkit`, unchanged) under `prompts/whole-review.md`, which turns a diff review into a whole-project one. Their findings are numbered together, a verifier reproduces them in batches of 10 and names duplicates, and the person picks what to fix as after an inspection. The person can leave reviewers out (`--reviewer`). 35% of the cap is kept for the verifier. The toolkit's `code-simplifier` changes code and is not used.
- **Project chat** (`src/chat.ts`, `studio chat`): a cheap confined concierge (config `concierge`) reads a digest of the project only, answers, asks back with one choice, and may propose a next run. Run starts and ends appear in the same timeline. A message can also go to a running run: it reaches the next role as a decision (not offered while an inspection or review runs, whose roles take no notes).
- **Earlier conversations** (`src/transcripts.ts`, `studio digest`): the person picks Claude Code / Codex sessions about the project's original folder; the studio copies only the message text, masks secrets, and the summarizer writes a history draft; the approved `project/history.md` goes to the concierge.
- **Import** (`src/importFolder.ts`): copy a folder to `~/Projects/<name>` or a place the person names (git: clone with history, remote removed; otherwise a copy without caches) and register it as existing code.
- **Settings and preflight**: the project's settings can be changed between runs; "preflight only" runs the confinement check with the current settings.
- **VMs** (`src/vmAdmin.ts`, page "VM"): list, make a project VM from a recipe (runs `scripts/vm-prepare.sh` with its log), delete leftovers of broken runs (`tmp-studio-*`, stopped, no run going). Build output (`.build`) is kept between throwaway VMs in `<records>/vm-cache`. With a test command and a VM, the starting version's tests run once in a VM and every role gets the result (`--test-cmd`). Roles wait for long VM jobs with `vm wait NAME`.
- **Version notice**: after a `git pull`, the page says the server needs a restart.

## Rules and skills (three layers)

Every role prompt is framed with: (1) `rules/fixed.md`, the same for every role and project, changed only by a person; (2) the person's rules (below); (3) the skills named per role in `config/roles.json` (`skills/<name>.md`). The CLIs run with their own settings, memories and skills switched off, so this is the only way such material reaches a role. The versions in force are stored with the run (`loop/context.json`) and in the ledger. The improver can edit the role instructions only; for the other layers it writes `suggestions`, which are shown to the person and never applied.

**The person's rules** (`src/rules.ts`, page "ルール" and each project's settings): coding conventions and folder structure, one Markdown file per subject, with `globs` in its head saying which files it is about (the form of rulesync and Claude Code). Shared rules are in `<projects root>/rules/`, a project's own in `<records>/project/rules/` (the same name replaces the shared one), its free notes in `<records>/project/rules.md`. A run gets a rule when its work folder has matching files (all of them while the folder has no source yet); a project can set one to always or never. `rules/library/` holds samples for Swift, Python, TypeScript and Kotlin/Android, used only once the person adds them. Inspections do not get the rules.

**The person's standing instructions** (`settings/instructions.md`, page "ルール"): the studio's counterpart of a global AGENTS.md.
Every framed role of every project gets them right after the fixed rules, which win over them. The studio's own texts (fixed rules, notes, role prompts) can be read at `#/instructions` but not changed there: the code parses the forms they ask for.
Samples the person changed or added are in `settings/rule-library/`; the repository's `rules/library/` stays as it came. `rules/fixed.ja.md` is a reading copy: change it together with `rules/fixed.md`. `prompts/summary.ja.json` holds a Japanese summary of each role's prompt with the prompt's hash; a test fails when a prompt changed and its summary was not looked at.

**What is left** (`src/usage.ts`, the bar at the bottom, `#/usage/<vendor>`): Claude and Codex are asked for their five-hour and weekly windows every five minutes while a page is open, without running a model; Gemini is not asked. No vendor tells an API key its balance, so the person may note it and the studio takes off what its own run records say it spent (`<projects root>/studio-balance.json`).

**Roles side by side** (`together` in `src/loop.ts`): work that needs nothing from each other starts at once, with no limit on the number: the reviewers, the verifier's batches, the council's first and second answers. A role alone is a group of one and takes the same path. Each has its own number, settings, preflight and prompt (`<run>/seats/NN/`) and its own copy; its cap is set aside when it starts, so the total holds for any number. Results come back in the order given. `state.running` lists who is at work. A role that broke out of its confinement stops the ones beside it; any other failure lets them end first. Roles that write in the work folder never run beside others.

**A branch of its own** (`--own-branch`, off by default; the GUI has it under 「実行する」 for a folder used in place): a run that changes files makes `studio/<run id>` from the current branch before its first commit and leaves the folder there. The studio never deletes a branch, and no role ever merges or pushes.

**Work done, something not checked** (`leftToCheck` in `src/report.ts`): a run that stopped at a limit with nothing wrong, only required items the auditor could not look at (a locked screen, for one), says so instead of "not finished". One button audits the same version again, only for those items, with its own cap (`auditAgain`, `--audit-again USD`); no role builds.

**In a copy of the folder** (`--in-copy`, off by default; project setting "写しで作業", `src/workCopy.ts`): a run that changes files clones the last commit of the folder's branch to `copies/<project>/<run id>` in the studio folder (no remote), and works there on `studio/<run id>`. The person's folder gets nothing until they press 「元のフォルダに取り込む」 on the run's page: the branch is fetched into their repository, and their branch takes it in as above (fast-forward, merge, or one commit; a clash puts everything back). Refused while their folder has uncommitted changes or is on another branch. The groups of a fix chain share the first group's copy (`--same-copy`). Uncommitted changes and files git ignores are not in the copy; a folder without git or without a commit cannot be copied. Not used for cloud runs, which have their own copy. The copies are not a cache: nothing deletes them.

**The app itself** (`src/product.ts`; project setting "アプリを作るコマンド", `--build-cmd CMD`): after a run the studio runs the project's own build command on a fresh copy of the accepted version, in the confinement of the host tests, and the run's page shows where the app is and its version. The page has a button for runs that ended before. Nothing goes to /Applications. macOS only.

**Protected files** (`src/protect.ts`; project setting "守るファイル", `--protect PATH`): files the roles may not change. Before every commit of a run the studio puts them back to how they were when the run began and keeps the role's change as a patch in `loop/protected/`; the run's page lists it, so a needed change becomes a proposal. A resumed run takes the list of now. Files git ignores are not covered. A copy of the studio itself starts with the files that confine and judge the roles (`STUDIO_GUARDS`). The folder of the running studio cannot be a work folder.

**The result of a run** (`src/report.ts`, `web/result.js`): a finished run shows a report made from its records: how it ended, each item's verdict in one sentence, what was fixed, what is left, what nobody could check, and steps that were cut short. The Japanese sentences are the auditor's own (`forPerson` in `audit.json`); older audits show their English evidence.

**Taking the work in, and pushing** (`src/branchWork.ts`): the run's page shows how big the change is and takes the branch into the one it came from (else `main`) with two presses: fast-forward when it can, a merge commit when both moved on, one squashed commit when asked. If they clash, everything is put back. The page then says how to undo it. Pushing is a separate button for each branch that is ahead of its remote; it names the address, the branch and the commits, never forces, runs no hooks (with a pre-push hook it refuses and gives the command), and shows git's answer.

**Subscription windows** (`src/planGate.ts`): no role is started while less than 10% of a window is left (`settings/plan.json`, `#/usage/<vendor>`; 0 = off; only Claude and Codex can be asked), and a role that ran into the limit is done again when the window is back. The run waits by itself, up to its time limit in all; beyond that it stops with `plan-window` and can be taken up again.

## Hand-over (STATUS.md)

After every step the facilitator rewrites `STATUS.md` in the work folder (not committed) and in the run folder: where the run stands, each criterion with its verdict and evidence, open findings by severity, decisions (including reverted rounds), changed files, cost so far, and how to continue with or without this system. It is built from the stored state, not written by a model, so it is there even when a run is cut off by a spending limit or a lost connection.

## Review lenses (vendored procedures)

`studio lens --lens code-review --workdir COPY --out DIR` runs the ponytail review procedure on a copy of a project (diff against `.prev/` when present). `studio lens --lens spec-review --workdir COPY --target spec.md --out DIR` runs the EGM Goldfish review of a specification with fresh-context subagents. Both procedures are kept unchanged under `vendor/` with their licences (MIT, Apache-2.0); `vendor/README.md` records source and version. A lens is one confined run that only reports.

## Runs in the cloud (GitHub Actions)

A project whose option 「動かす場所」 is the cloud has its runs worked on by a Linux machine of GitHub; the screen stays on the Mac.

- `src/cloud.ts` (Mac): sends the job, follows it, brings records and commits back. `src/cloudJob.ts` (there): unpacks, runs the same `studio` command, saves its state every 30 s. `src/cloudWork.ts`: how the folder and the records travel. `cloud/studio.yml`: the workflow.
- Everything goes through one **private** repository of the person's, with the sign-in their git has. Branches `job/<id>`, `state/<id>`, `stop/<id>`; all are deleted at the end. A public repository is refused.
- The sign-in of Claude (`claude setup-token`) is a secret of that repository, `CLAUDE_CODE_OAUTH_TOKEN`; the person puts it there. The studio never sees it on the Mac. In the cloud the preflight proves before every run that shell commands cannot read it.
- The process on the Mac (`studio cloud --run <folder>`) only stands in for the run. It may end at any time; `serve` starts another that catches up.
- One machine works 325 minutes at most, then a second one goes on from the saved state.
- The work folder on the Mac changes only when it is still as it was sent; otherwise the commits wait under `refs/studio/cloud/<id>/`.
- Not there yet: Mac tools (Swift, VM, screen), Codex, Antigravity, API-key billing, submodules, Git LFS.

## GUI checks in a macOS VM

For apps with windows (the confinement cannot open them, and widening it opens a way out):

1. `scripts/vm-setup.sh` once: Tart into `~/.attractorstudio/tools`, a golden macOS 15 VM `studio-gui-base` with no
   network (its own firewall), no host folders, and the screen-recording grant.
2. One VM for everything (`studio-dev`: Xcode, Python with Kivy, Node), from the page "VM" or with
   `scripts/vm-prepare.sh NAME SCRIPT[,SCRIPT...]`: a copy with the runtimes installed; the network is open only while
   the scripts run. A project that needs more gets a script of its own, added with `REUSE=1`. Runs never share a VM:
   each role works in a throwaway copy.
3. `studio loop ... --vm NAME --vm-note "what is in it"`: the build and audit roles each get a throwaway copy
   and the helper `.studio-vm/vm` (sync, run, shot, ui, click, type, key ...). Requests go through files in
   the workdir to a broker outside the sandbox (`src/vm.ts`), which only does those actions.
   The VM starts at the role's first request, and only one runs at a time on the Mac (`cache/vm.lock`): it takes
   6 GB. Builds and tests belong in the sandbox; the VM is for looking at the app. For Swift, the sandbox gives each
   work folder private system temp and cache folders (`DIRHELPER_USER_DIR_SUFFIX`, `src/toolkits.ts`).
4. `scripts/vm-smoke.sh NAME APP_DIR OUT_DIR` tries the whole path without a model.

## GUI checks without a VM (Agent Screen)

For apps made of standard controls (Swift), while the person is at the Mac: about 150 MB instead of 6 GB. Chosen per
project (`screen: agent-screen`). Apps that draw everything themselves (Kivy) ignore clicks in the background, and
nothing works while the screen is locked: both stay in the VM. The tests before the first round still use the VM if one is named.

- Agent Screen (MIT, https://github.com/Fanzzzd/agent-screen) is installed by the person, who also gives it the macOS
  permissions. It can operate every app, so roles never reach it: `src/screen.ts` offers them a few fixed actions
  (`.studio-screen/screen open, ui, act, shot, click ...`), and never one that takes the person's pointer.
- The role's build runs as a copy with its own identifier, home and signature (`src/screenApp.ts`), confined from inside:
  a small library (`native/confine.c`) applies the profile before the app's own code, because an app wrapped in
  `sandbox-exec` gets no window. `native/confined.c` then asks macOS from outside whether the confinement holds; if not, the app is ended.
- Known limit: a standard app needs macOS services, so the profile allows by default and denies what matters (network,
  the home folder, writes, other apps, keychain, clipboard, camera). It is weaker than the VM.
- `studio screen-check --workdir COPY --target APP` tries all of it, free.

### Tests a role's sandbox cannot run

Project setting "studio がこの Mac でテストを流し、結果を役に渡す" (`--host-tests --test-cmd CMD`, macOS, off by default). A
role asks through `.studio-tests/tests run`; the studio runs the person's own test command, never one the role names,
in the confinement of an app under test (`src/hostTests.ts`): no network, none of the person's files, an empty home
folder, and no clipboard (tests that use it fail there; the roles are told so). A probe shows first that these walls stand. `studio test-check --workdir COPY --test-cmd CMD` tries it, free.

## Screen checks of Android apps

An Android emulator cannot run inside a macOS VM (Apple's virtualization does not nest there), so it runs on the Mac
itself, next to the confinement. Gradle cannot run in the confinement (it needs the Mac's loopback, which the sandbox
opens only as a whole), so the app is built in the macOS VM. For a project, choose the tool set `android` and that VM:

- The VM gets Java and a copy of the Mac's Android SDK (`scripts/vm-android.sh`, part of "all in one"), and each
  project's libraries (`scripts/vm-gradle-libs.sh`; again after they change). Both are on the page "VM". Roles build
  offline there and fetch the app with `.studio-vm/vm get`.
- For the screen the role gets the
  helper `.studio-android/device` (install, start, shot, ui, tap, swipe, type, log, test ...). It gets no shell in the phone.
- The phone is a new, empty virtual device for each role, started at its first request and deleted afterwards. Your own
  virtual devices, your adb and connected phones are not touched.
- It has no network: the emulator is started without Wi-Fi and with its other network restricted, and it is used only
  after a check from inside it has shown, for about a minute, that neither this Mac nor the internet can be reached (`src/android.ts`, `walled`).
- Needs from Android Studio: the emulator and one phone system image. `studio android-check` tries all of it, free.
