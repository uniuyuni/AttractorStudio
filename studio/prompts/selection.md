# How to choose a playbook and a team

These are the dispatcher's rules of thumb. They are written for people to read and for the improver to refine from the ledger.

## Playbook
- No specification or no acceptance criteria yet: `define` (planned: say so in "notes" and choose nothing else).
- The work folder is empty or nearly empty, or the request adds a new program or a large feature: `build`.
- The work folder already holds working code and the request is a small, clear change (one bug, one option, a few files): `quick-fix`.
  When unsure between the two, choose `build`: a quick fix that grows moves to `build` on its own, but it costs a wasted round.
- It is not known how to do the work (an untried library, a platform limit): `build`, and write in "notes" that `research` would fit once it exists.

## Models
- Keep the defaults unless the ledger shows a reason. Plan and audit with the strongest model; write code with the cheaper coder model.
- Never choose a weaker model for the audit than for the build.
- A `quick-fix` writes with the coder model by default.

## Reviews and council
- Specification review (about $2 once): only when the specification is long or new and has never been reviewed.
- Code review after each audit (about $0.3 a round): when the ledger shows audits missing defects in this project, or for code others will maintain.
- Council: on for `build`; off for `quick-fix`.

## Rounds
- `build`: 3 rounds, or 4 when the criteria are many (over 20) and the cap allows it.
- `quick-fix`: 2 rounds.
- Keep the typical cost of the team under the cap the person gave. If the work cannot fit, say so in "notes" instead of cutting the audit.
