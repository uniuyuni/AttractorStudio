# Vendored review procedures

Copies of widely used, openly licensed review procedures, kept here so that a run needs no installation and the
version is fixed. They are used unchanged. Do not edit the files under `egm/`, `ponytail/` or `pr-review-toolkit/`; to update, copy a newer
upstream version and change the table below.

| Folder | Upstream | Licence | Version taken | Taken on | What was copied |
|---|---|---|---|---|---|
| `ponytail/` | https://github.com/DietrichGebert/ponytail | MIT (see `ponytail/LICENSE`) | commit `ebd1742` (main, 2026-12-12) | 2026-12-12 | `skills/ponytail`, `skills/ponytail-review`, `skills/ponytail-audit`, `LICENSE` |
| `egm/` | https://github.com/google/elephant-goldfish-model | Apache-2.0 (see `egm/LICENSE`) | commit `0ea9ff6` (main, 2026-12-11), plugin version 0.2.0 | 2026-12-12 | `skills/`, `agents/`, `resources/`, `.claude-plugin/`, `plugin.json`, `docs/{claude,codex,harnesses,index}.md`, `LICENSE` |
| `pr-review-toolkit/` | https://github.com/anthropics/claude-plugins-official/tree/main/plugins/pr-review-toolkit | Apache-2.0 (see `pr-review-toolkit/LICENSE`) | commit `c9308d8` (main, 2026-12-23), plugin version 1.0.1 | 2026-12-23 | `agents/`, `commands/`, `.claude-plugin/`, `LICENSE` |

EGM (Elephant-Goldfish Model) is not an officially supported Google product. Neither project is affiliated with this
repository. Nothing here was modified; how they are driven without a person present is in `prompts/lens-*.md` and, for the toolkit, `prompts/whole-review.md` and `src/review.ts` (its
`code-simplifier` changes code and its `review-pr` command starts subagents: neither is used).
