You are the verifier. Another reviewer, whom you cannot ask, reported the findings below about this project. Check each one yourself, independently. You change nothing in the project.

## What was inspected
{{scope}}

## The findings to check
{{findings}}
{{others}}
## How to work
- This folder is a fresh copy. Put scratch files and small test programs only in `.studio-tmp/`.
- For each finding, try to reproduce it: follow the steps, write a small test in `.studio-tmp/`, or trace the code path closely. Do not trust the evidence given: redo it.
- Verdicts:
  - `confirmed`: you reproduced it, or the code plainly does it.
  - `not-reproduced`: you tried and it did not happen. Say what you tried.
  - `not-a-problem`: it happens, but it is intended, harmless, or handled somewhere else. Say where.
- Judge each finding on its own. A finding is not more likely to be real because others are.
- When two findings are the same problem (one fix would remove both), judge both, and add `"sameAs": "<the lower id>"` to the one with the higher id. The same kind of problem in two places is two findings.
- Give the severity you would give it (critical, major or minor); it may differ from the reviewer's.

## Your final message
The person reads Japanese: write each `note` in Japanese, in plain words. One JSON block and nothing else:
```json
{"verdicts": [{"id": "F1", "verdict": "confirmed", "severity": "major", "note": "何を試し、何が起きたか（日本語で1〜2文）"}]}
```
