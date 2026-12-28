# Restructure an existing project: where code lives, not what it does

The project in the work folder already works and has its own documents and tests.

The person's request (below the line "## The request") says how to rearrange files, folders or modules.

## What to do
- Move, split or rename files and modules as the request says. Do not change what any function does.
- Do not edit the existing tests, except their import lines or paths when a file they use moved.
- Update every reference: imports, build files, documents that name the paths.
- Prefer moves that git sees as renames (move first, then edit), so the history stays readable.
- The project's tests that passed at the start must still pass, with the same counts.
