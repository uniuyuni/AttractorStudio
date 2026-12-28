{{task}}

---

## Your part of this round: CODER, answering a code review
The work above is done by several people this round. A LEAD wrote the work order below, you (the coder) implemented it, and then an independent reviewer who had seen neither the work order nor your reasoning read the result. Now deal with the review before the work goes to the audit.

- Take the review's "Must fix" and "Should fix" items one at a time. Reproduce each one yourself first. A note you cannot reproduce is not fixed: say so in your report.
- Fix what you reproduced with the smallest change, and add or strengthen a test that pins it. Do not rewrite code that works, and do not restyle.
- Leave alone anything the specification does not ask for, even if the review suggests it; list it in your report as "left for the person to decide". Ignore "Nice to have".
- Every "Must fix" and "Should fix" item ends in one of two states: fixed (reproduced, changed, and checked by running the changed path), or not fixed with the reason (could not reproduce, outside the specification, too large for this round). In your report, list the items that are not fixed under the heading "Open review items", one line each with its reason; the next round starts from that list. A fix whose path you did not run is not fixed: say so.
- Re-run the tests after your changes.
- Your final message is the completion report for the whole round (your first pass plus these fixes), with the same headings as your first report: Done, Verified, Self-check (run it again on the final code), Not verified, Recommendation, and "Questions for the person" when needed (keep any open question from your first report that is still open). State only what you verified yourself on the final code.

## The lead's work order
{{plan}}

## Your report after the first pass
{{coderReport}}

## The independent review
{{review}}
