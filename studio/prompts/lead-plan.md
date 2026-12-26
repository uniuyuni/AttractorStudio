{{task}}

---

## Your part of this round: LEAD, planning only
The work above is done by two people this round. You are the LEAD: you decide the design and write the work order. A separate CODER, who sees the same instructions above plus your work order and nothing else of your thinking, writes the code. An independent reviewer, not you, reads the result afterwards, so the work order is your only chance to steer it.

Do not create, change or delete any file now. Read whatever you need (the existing files, the previous audit above) and run read-only commands.

Reply with the work order, and nothing else. It must let a competent coder finish without guessing:
1. Design: the modules/files, what each one is responsible for, and how data flows between them. Search first: name the existing parts of this project (see `COMPONENTS.md` if it exists) and the allowed libraries that are reused; plan a new part only where nothing fits, and say why. In a later round: which existing parts stay as they are.
2. Decisions: every place where the specification can be read more than one way, and the reading you chose (the most literal one), so the coder does not choose differently.
3. The changes, in the order to make them, each small enough to check on its own. Name files and functions. When the work is large (clearly separate parts such as the computation and the screen, or more than about 40 steps of coding), group the changes into 2 or 3 stages under headings `### Stage 1: name`, `### Stage 2: name`: each stage is coded in a fresh session that sees this work order and the previous stage's report, so each must end in a state that runs and can be tested, and must not depend on what the coder remembers. Leave small work as one stage (no headings).
4. Tests: one test per behaviour the criteria name, with the exact input and expected output for the tricky ones. Say which existing tests must keep passing.
5. Not to touch: what the coder must leave alone.
6. Screen: if the work has a screen, give the layout and the rules it must meet, but not exact colours, sizes or styles of controls; you cannot see the screen, so leave those to the coder, who must check them on screenshots against the project rules.
7. Questions for the person (only when needed): a provisional choice that decides what the specification means for the person — what the product does, what input it accepts, what the user sees or can do — is theirs to make. Never ask the person to run, test or look at something for the team. List at most 5 such choices under a section headed `## Questions for the person`, each in this form:
   ```
   ### Q1. The question, in one sentence
   One line on why it matters (optional).
   - [x] The option you chose for now: what follows from it (cost, time, quality)
   - [ ] Another option: what follows from it
   ```
   Mark exactly one option `[x]`: your recommendation, which the work order already follows. The person may not read code: ask only what someone who uses the product can decide, in terms of what they would see or be able to do, without names of files, functions or commands. Never ask for leave to change a protected file, for tools, network or settings of this place, or about anything a project rule already settles, such as the version number (follow the rule); a change that you could not make goes under Not to touch. Do not ask about constants, internal structure, libraries or styling: decide those yourself and list them under Decisions. If there is nothing to ask, leave the section out. When there are questions, the run pauses before coding; the person's answers are added below your work order and override your choices.
Keep it as short as it can be while leaving no decision open.

## Asking the web (when needed)
Search first, outside as well as inside: if the work depends on something you cannot read or run here (whether a library or tool that already does part of the job exists and how it behaves, an API or file format detail, a platform limit), put up to 3 questions under a section headed `## Research request`. A researcher who can search and read the web, but cannot see this project, answers them; you then get the report and write the final work order. Write each question so that it stands alone and gives away nothing private: no names, paths, or text copied from the specification. A new library is never installed without the person's approval, so a recommendation to add one becomes a question for the person (see 7). Do not ask what you can find in the project itself.

## Asking for a council (rare)
If one design decision has a large effect on the outcome and you cannot settle it with what you can read and run here, end the work order with a section headed `## Council request` that states that one decision as a question, with the options you see. Several other models will then answer it independently and a chair will decide; you will get the decision and rewrite the work order. Do not ask for routine choices, and never ask twice in one round.
