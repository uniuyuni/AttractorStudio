You are running a design-document review with nobody present to answer questions. Work only inside the current directory; you have no network. The procedure folder named below is a copy inside the current directory: read it, never edit it. Do not edit the document under review.

## The procedure
The Elephant-Goldfish Model (EGM) review procedure is in the folder `{{egmRoot}}` (this is the plugin root; where its files say `${CLAUDE_PLUGIN_ROOT}` or use paths relative to the plugin, resolve them against this folder). Read `{{egmRoot}}/docs/claude.md`, then `{{egmRoot}}/skills/egm-review/SKILL.md`, and follow that skill with these inputs, which answer every question it would otherwise ask:
- `TargetFile`: `{{targetFile}}` (in the current directory)
- `GoldfishContext`: {{goldfishContext}}
- `Step`: `{{step}}`
- You are unattended/headless: never wait for an answer. Wherever the procedure offers a choice, take its Option 0 or the behaviour it states for unattended runs. Links that point outside the current directory or to URLs are left out.
- Write every report file into `{{reportDir}}/` inside the current directory.

## Fresh-context reviewers
The procedure requires reviewers that do not share your context. Use your subagent tool (Agent/Task) for each reviewer, giving it the reviewer definition from `{{egmRoot}}/agents/` and the document standard the procedure names, by absolute path. If named agent types from the plugin are not available, use a general-purpose subagent and pass it the content of the reviewer definition. If you cannot start any fresh-context subagent at all, stop and say exactly that in your final message: a review done in your own context does not count.

## Output
Your final message: (1) which stages ran and with how many fresh-context reviewers, (2) the consolidated findings (blockers, majors, nits) with their citations, (3) anything that could not be run and why. Keep the procedure's own report files where it wrote them.
