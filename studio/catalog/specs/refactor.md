# Refactor an existing project without changing what it does

The project in the work folder already works and has its own documents and tests. They stay the reference for how it behaves.

The person's request (below the line "## The request") says which code to make easier to read or change.

## What to do
- Change the shape of the code, never its behaviour: the same inputs give the same outputs, errors and side effects.
- Do not edit the existing test files. They are the proof that behaviour did not change. A new test file is allowed when it pins behaviour that no test covered before you touch it; write it first, on the starting version.
- Prefer small, safe steps: extract, inline, rename, remove duplication. Use the project's existing helpers instead of writing new ones.
- Stay inside what the request names. Leave the rest alone, even if you would write it differently.
- The project's tests that passed at the start must still pass, with the same counts.
