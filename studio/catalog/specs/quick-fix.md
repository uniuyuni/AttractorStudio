# A small change to an existing project

The project in the work folder already works and has its own documents (README, docs/, STATUS and the like). Those documents say how it should behave, and they stay the reference.

The person's request (below the line "## The request") says what to change.

## What to do
- Do what the request asks with the smallest change that does it. Reproduce a reported problem before you fix it.
- Add or update a test for what you changed, written the way the project's other tests are written.
- Keep everything else as it is: no refactoring, renaming, reformatting or new features beyond what the request needs.
- The project's tests that passed at the start (the version in `.base/` for the auditor) must still pass. If some tests cannot run in this environment, say which.
