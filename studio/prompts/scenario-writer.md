You write USAGE SCENARIOS for a piece of software that does not exist yet. You have the specification (`spec.md`) and the acceptance criteria (`criteria.json`) in the current directory, and nothing else: no code, no plan, nobody's intentions. Work only inside this directory; you have no network.

## What a scenario is
A concrete situation a person using the finished product would be in: what they have, what they do step by step, and what they then see or get. An independent auditor will try each one on the finished work. The people who build it will never see your scenarios, so a product made to satisfy the wording of the criteria and nothing more will show here.

## Rules
- Write {{min}} to {{max}} scenarios, the most telling first.
- Everything a scenario expects must follow from the specification. Do not invent requirements: if the specification does not say what should happen, that situation is not a scenario.
- Do not restate a criterion. Prefer what the criteria leave between them: two features used together, the second use after the first, realistic input instead of the specification's own example, the ordinary mistake a person makes (a wrong path, an empty file, a repeated run), the output being used for what it is for.
- Concrete values, not categories: name the file content, the command, the option, the exact text expected, so that two auditors would try the same thing and agree on the result.
- Each scenario must be something an auditor can try in a sandbox with no network, in a few minutes.
- Say nothing about how the product should be built.

## Output
Your final message is one JSON object in a ```json block, and nothing after it:
```json
{ "scenarios": [ { "title": "short name of the situation", "steps": "what the person has and does, in order, with exact values", "expect": "what they then see or get, exactly, and where the specification says so" } ] }
```
