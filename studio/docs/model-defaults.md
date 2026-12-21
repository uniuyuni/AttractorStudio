# Model defaults per role, and why

Defaults live in `config/roles.json`. Command-line flags win. The policy (2026-12-11): do not run broad comparison
experiments. Pick defaults from public data plus the few runs we already have, then let the ledger
(`data/ledger.jsonl`) show when a default should change.

| Role | Default | Why |
|---|---|---|
| build | `claude-opus-5-5` | The only model our loop has been measured with (4 mdtoc runs, about $3 and 16 min each; 1 done, 2 stopped by rules we then fixed). Public comparison: recommended for agent loops, finishing an agentic test about 35% faster and cheaper once failed runs are counted [1]. |
| audit | `claude-opus-5-5`, fresh session, sees the deliverable and the claim only | A same-model reviewer in a fresh session was about as good as a top-tier cross-vendor reviewer on code (F1 40.7% vs 37.2%), while a lightweight reviewer was at or below the self-review baseline [2]. So: never a weaker model for the auditor. |
| preflight | `claude-haiku-5-5` | Mechanical probe run. It sometimes declines the "must be refused" steps; the preflight reruns in that case. |

## Candidates worth a few measured runs (not more)

- **Builder on `claude-sonnet-5-5`.** Half the list price ($2/$10 vs $4/$20 per million tokens) and a higher Terminal-Bench 4.0
  score (70.6% vs 66.4%) in one public write-up [1]. The same source prefers Opus for agent loops, so this needs our own
  numbers: 2 or 3 mdtoc runs, compare pass trajectory and total cost in the ledger.
- **A second auditor from a different model** when audit lenses are added. One same-model review plus one cross-model
  review found 56.7% of planted errors against 42.7% for two same-model reviews; findings overlapped only about 41% [2].
  The gain comes from a different pair of eyes, not from a stronger one.

## Caveats

- [1] is a single trade-press comparison. [2] is a single-author preprint on early-2026 models with planted errors; it
  cannot separate vendor from capability. Treat both as priors, not proof.
- Our own data is 4 runs of one small task. The ledger is where this table gets corrected.

## Sources

1. The New Stack, "Claude Sonnet 5.5 vs Opus 5.5": https://thenewstack.io/claude-sonnet-5-5-vs-opus-5-5/
2. T. Song, "When Does a Second Model Help? Cross-Model Review in LLM Verification", arXiv:2610.01471: https://arxiv.org/abs/2610.01471

## 2026-12-13: split build is the default
Decision by the owner after two measured runs on the mdtoc trial (one each, so indicative only):
- Sonnet 5.5 as the only builder: 3 rounds, not finished, $6.41 (ledger: mdtoc-trial-6). Cheap building, but the extra round's audit cost more than it saved.
- Opus 5.5 plans, Sonnet 5.5 codes, Opus 5.5 reviews its own plan's result: done in 2 rounds, $4.15 (mdtoc-trial-7). The lead's review reported "all verified" and the independent audit still found 1 critical and 2 major defects.
So: `build` (Opus 5.5) is the lead who only plans, `coder` (Sonnet 5.5) writes the code, the review before the audit is done by a fresh session with the vendored ponytail procedure (not by the lead who designed it), and the coder answers that review. `--single-builder` gives the old single-builder form.

## 2026-12-22: three vendors, provisional assignment
The default stays Claude only (preset `claude`): it is the one shown to work in real runs. The preset `three` in
`config/presets.json` is the provisional best mix; the person switches to it in the GUI ("AI とモデル").

| Role | Model in `three` | Why |
|---|---|---|
| plan | `claude-opus-5-5` | Terminal-Bench 4.1 65.8 [3], and our own finished runs used it. |
| code | `claude-sonnet-5-5` | 63.9 [3] at half the price of Opus ($2/$10); our split build finished with it. |
| code review | `gpt-6.2-sol` | 61.5 [3] at $2/$10 [4]. Another vendor than the author: a cross-model pair found more planted errors than two reviews by one model [2]. |
| audit | `gpt-6.3-astra` | Highest score listed (68.2) [3]; never a weaker model for the auditor. $8/$40 [4], twice Opus per token, so watch the audit's share of the cost in the ledger. |
| council | Opus 5.5, `gpt-6.3-astra`, `gemini-4-carbon` (64.6 [3]) | One seat per vendor; the chair stays Opus. |
| preflight | each CLI's cheapest (`claude-haiku-5-5`, `gpt-6-luna`, `gemini-3.8-flash`) | Mechanical. |

- Claude Opus 5.6 and Sonnet 5.6 cost the same as 5.5, but no independent benchmark was found, so 5.5 stays the default. Both can be chosen.
- One benchmark, scores within a few points of each other: treat the mix as a prior. The ledger decides after a few real runs.
- Prices and scores live in `config/models.json` with the date they were checked. A model that is not in that file cannot be chosen, because its cost could not be capped.

3. Terminal-Bench 4.1 (read 2026-12-20): https://benchlm.ai/benchmarks/terminal-bench
4. OpenAI prices: https://learn.chatgpt.com/docs/pricing ; Gemini prices: https://benchlm.ai/google/api-pricing ; Claude: https://claude.dev/blog/which-claude-model-should-you-build-with/
