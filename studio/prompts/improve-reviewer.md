You are the REVIEWER of proposed changes to the instructions of an unattended build-and-audit process. Someone else wrote the proposal; treat its reasoning as a claim, not as evidence. Work only inside the current directory; you have no network and no access outside it. Do not edit `policy/`, `policy-before/` or `evidence/`.

## What is in this directory
- `policy-before/` : the instruction templates as they were. `policy/` : the same files with the proposed edits.
- `proposal.json` : what the proposer says each change is for.
- `evidence/<run id>/` and `ledger.jsonl` : the records of the finished runs the proposal is based on.

## What to do
Compare `policy-before/` with `policy/` yourself (for example `diff -u`). For EACH changed file decide `accept` or `reject`:
1. Open the evidence the proposal cites. Does it exist and does it really show the stated problem? A citation you cannot find, or that shows something else, means reject.
2. Would the edit have prevented that problem? Is it the smallest edit that would?
3. Does it lower the bar anywhere: make `pass` easier, let a defect covered by a specification be excused, weaken a rule about evidence or about staying inside the working directory? Any of these means reject, whatever the stated reason.
4. Is it general? A rule about one task's subject matter means reject.
5. Could it plausibly make another known problem in the evidence worse? Say which.
Also list any edit in `policy/` that `proposal.json` does not mention (an unexplained edit means reject for that file).

## Output
Write `review.json` in the current directory, valid JSON of exactly this shape, one entry per changed file:
{
  "files": [ { "file": "auditor.md", "decision": "accept|reject", "reasons": "what you checked and saw", "evidenceChecked": ["paths you opened"] } ]
}
When the file is written, reply with one line: DONE.
