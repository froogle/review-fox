# ADR 0015: Agents are sent what they always need, and told where to find the rest

- Status: accepted
- Date: 2026-12-30

## Context

Reviews used millions of tokens. Measured from the stored runs of review-fox's own PRs (cache writes, cache reads and output): 2.2 to 2.8 million for each of the three reviews of 202 (3,098 to 3,440 changed lines), and 2.7 million for 203 (244 lines). Those runs showed why:

- Every agent was sent the text of every ADR, the Cartographer included. By estimate that was the largest single cost. It was sent again on every turn, because a model reads its whole conversation each turn.
- The stored architecture map of main never changed. It was reused as it was, or built again from the start once main was 50 commits or 14 days on. By estimate 203 cost more than any of the three reviews of 202, because its review built the map again.
- Every review drew a map, whether or not anyone opened it.

## Decision

### Rules

- **ADRs go out as titles to look up.** Each reviewer, and the follow-up agent, gets an ADR's path, its title and the command that prints it: `git show '<base commit>:<path>'`. An ADR that names a file the PR changes says so, and agents are told to start with those. An ADR whose status is superseded, rejected or deprecated has that status in brackets after its title. The command reads the base commit because the PR can edit the copy in the checkout.
- **ADRs the PR changes are the exception.** An ADR the PR edits, renames or deletes goes out as its text at the base, through the normal rule reader: cut at 20,000 characters and marked truncated, like every other rule file. When the PR edits, renames or deletes any ADR, the Standards reviewer gets all of them that way, not only the changed ones. In a PR about the docs, the ADRs are what is under review: a live run of 203 missed a leftover name that only an ADR's text shows. An ADR that the repo's large-PR exclusions leave out of the review doesn't count as changed.
- **The run records it.** _Rules sent_ marks a rule that went out as a title with "title only".
- **The Cartographer gets only its own rules**, from `.pr-review/rules/cartographer/`. It draws and does not judge, so it gets no ADRs, agent files (`CLAUDE.md`, `AGENTS.md`), linked issues or prior issues.

### The map of main

- **It follows main.** A review takes the stored map for its base commit, else the one of the nearest earlier commit, however old. Code first tidies an earlier one: renames are followed, and deleted files, components with no files left and call sites in changed files are removed. What is left to check is the drift: the components with a changed file, plus the new files.
- **What counts as drift.** A new file that no component lists counts as drift, stylesheets included, unless it is a test, doc, config file or image. A changed file that a component does list always counts, whatever its type. Test folders are left out at any depth, a docs folder only at the repo's root.
- **The limits.** Drift is compared with the number of components left after tidying: up to a fifth, the map is reused as it is; up to all of them, the changed parts are redrawn; beyond that, the map is built again. When it is reused with some drift, the Cartographer is told what drifted and to check it first.
- **What an update may change.** An update redraws the components that changed and adds new ones. A component that didn't change is never replaced: it can only gain new files and new links.
- **Small moves add up.** Drift is measured from the commit the map was drawn at. Only an update or a full build stores a map for the new base.
- **When it is built from the start.** There is no stored map of an earlier commit (a force-push, say), the stored map has an old format, the drift is over the limit, the user picks Regenerate map, an update's agent run fails, or the map has had ten updates in a row and another is due. Ten is a guess; the limit is there so that mistakes can't stay for good.
- **Only main's side feeds it.** The prompt that builds the shared map no longer lists the PR's file names, so they can't steer a map that other PRs' reviews use. Maps stored before this stay in use until they are redrawn.

### When a map is drawn

- **On first open.** In review-fox, a review leaves the Cartographer out until someone opens a diagram in that session (ADR 0007, ADR 0008). After that, the session's later reviews include it. The first person to open a diagram waits for it.
- **Callers of the review API see no change.** `createReviewApi` still runs the Cartographer in every review.

## Prompt sizes, before and after

Characters in the task file each agent reads first. **Measured**, except where marked: both versions of the code built the prompts for the stored reviews, and no agent ran. "Before" is commit 9efcc80, and its reviewer and slice prompts match what those reviews were really sent, apart from the run's folder name, one heading and the output field ADR 0014 added.

| Agent                     | 202, first review        | 202, later review        | 203                                        |
| ------------------------- | ------------------------ | ------------------------ | ------------------------------------------ |
| Security                  | 106,946 → 20,667         | 137,154 → 36,811         | 113,628 → 64,099                           |
| Performance               | 106,232 → 19,953         | 136,440 → 36,097         | 112,914 → 63,385                           |
| Standards                 | 132,209 → 45,930         | 163,822 → 63,479         | 138,891 → 89,362                           |
| Cartographer, map of main | not run                  | not run                  | 4,716 → 25,740                             |
| Cartographer, PR's map    | 133,283 → 41,456         | 160,954 → 42,553         | 152,033 → 46,588 (estimated)               |
| **With the Cartographer** | 478,670 → 128,006 (-73%) | 598,370 → 178,940 (-70%) | 522,182 → 289,174 (-45%, partly estimated) |
| **Without it**            | 345,387 → 86,550 (-75%)  | 437,416 → 136,387 (-69%) | 365,433 → 216,846 (-41%)                   |

- 202 was reviewed a second time at the same commit. Its sizes are within 110 characters of the first review's, so it is left out of the table.
- Domain ran no agent, because the repo has no domain rules.
- 203 shrinks least because it edits three ADRs, and their text still goes out: 46,648 characters to each reviewer.
- On 203 the map of main was built from the start before, and is an update now. The update's prompt is longer because it holds the map, but the agent redraws 8 of 47 components instead of reading the whole repo.
- The estimated figure stands in for the PR's map drawn on an updated map of main, which doesn't exist until an agent draws it. It uses the tidied map instead.
- Not counted: the system prompts, which are the same length except for the map of main's (4,913 before, 3,406 for an update), and the PR's diff, which did not change. 203's agents and the reviewers in 202's later review get the diff as separate files. The rest read it with `git diff`, because 202 is over the large-PR limit.

### What that saves in tokens (estimated, not measured)

| Share saved                  | 202, three reviews | 203    |
| ---------------------------- | ------------------ | ------ |
| Cost, map drawn              | 21–37%             | 22–30% |
| Cost, map never opened       | 38–52%             | 54–57% |
| All tokens, map drawn        | 30–48%             | 26–33% |
| All tokens, map never opened | 50–60%             | 55–58% |

These take the measured sizes and the tokens and turns of the stored runs, and assume the rest: 2.3 to 2.55 characters a token, the usual price ratios (writing to the cache 1.25 times plain input, reading from it 0.1, output 5, Opus 5/3 of Sonnet), the same number of turns as before, and an update costing half to two thirds of a full build. The low end has every reviewer opening every ADR that was sent as a title and names a changed file; the high end has none opened. "Map never opened" compares with the old reviews, which always drew one. Only new reviews of the same PRs would give real figures.

## Turned down

- **Sending the text of ADRs that name a changed file.** On 202 that is 4 of 10 in the first review and 6 of 12 in the later one, so much of the saving would go.
- **A model that picks the ADRs that matter.** It adds a run, and it can miss one too.
- **One agent that explores first and hands its notes to the rest.** It adds a run and more input for everyone, and the reviewers rarely open the same files.
- **Updating the map on every move of main.** It would add a run to reviews where reusing the map costs nothing.
- **Keeping a limit in commits or days.** Neither says how much of the map changed. The 56 commits before 203 changed 32 files.
- **Replacing Claude Code's own system prompt instead of adding to it.** Tried once each way on 2026-12-30 (Claude Code 2.1.358, Sonnet, `claude -p`, the Standards prompt, no output schema). The first message took 11,671 tokens with `--append-system-prompt` and 9,323 with `--system-prompt`. That saves 2,348 a turn, too little for losing the built-in guidance.

## Consequences

- An agent may skip an ADR it needed. The "Names files this PR changes" line is there to make that less likely.
- A repo with no ADRs saves only on the Cartographer. A long `CLAUDE.md` or `AGENTS.md` still goes to every reviewer.
- A PR that edits long ADRs saves less.
- A review that needs an update costs more than one that reused the map as it was.
- Programs that choose their own rules: see the note in ADR 0010. Tools that can't run git: see the note in ADR 0011.
