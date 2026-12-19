# Add tests to an existing project

The project in the work folder already works. The person's request (below the line "## The request") says what to cover with tests.

## What to do
- Write tests only. Do not change any file that is not a test (or a test fixture or test helper). When a test shows a real bug, do not fix it: keep the test, mark it the way the project marks a known failure (or skip it with the reason), and list the bug in the report.
- Write the tests the way the project's other tests are written: the same framework, folder, naming and style.
- Each test checks one behaviour that a user of the code relies on, and would fail if that behaviour broke. No test that only repeats the code's own lines.
- The project's tests that passed at the start must still pass.
