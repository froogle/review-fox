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
- **ADRs the PR changes are the exception.** An ADR the PR edits, renames or deletes goes out as its text at the base, through the normal rule reader: cut at 20,000 characters and marked truncated, like every other rule file. When the PR edits, renames or deletes any ADR, the Standards reviewer gets all of them that way, not only the changed ones. In a PR about the docs, the ADRs are part of what is under review, and with titles only, Standards found less in 203 (see _What the reviews found_). An ADR that the repo's large-PR exclusions leave out of the review doesn't count as changed.
- **The run records it.** _Rules sent_ marks a rule that went out as a title with "title only".
- **The Cartographer gets only its own rules**, from `.pr-review/rules/cartographer/`. It draws and does not judge, so it gets no ADRs, agent files (`CLAUDE.md`, `AGENTS.md`), linked issues or prior issues.

### The map of main

- **It follows main.** A review takes the stored map for its base commit, else the one of the nearest earlier commit among the last 5,000, whatever its age in days. Code first tidies an earlier one: renames are followed, and deleted files, components with no files left and call sites in changed files are removed. What is left to check is the drift: the components with a changed file, plus the new files.
- **What counts as drift.** A new file that no component lists counts as drift, stylesheets included, unless it is a test, doc, config file or image. A changed file that a component does list always counts, whatever its type. Test folders are left out at any depth, a docs folder only at the repo's root.
- **The limits.** Drift is compared with the number of components left after tidying: up to a fifth, the map is reused as it is; up to all of them, the changed parts are redrawn; beyond that, the map is built again. When it is reused with some drift, the Cartographer is told what drifted, and that those links may be out of date.
- **What an update may change.** An update redraws the components that changed and adds new ones. A component that didn't change is never replaced: it can only gain new files and new links, and lose its links to a component that is gone.
- **Small moves add up.** Drift is measured from the commit the map was drawn at. Only an update or a full build stores a map for the new base.
- **When it is built from the start.** There is no stored map of any of the last 5,000 commits (after a force-push, say), git can't compare the stored map's commit with the base, the stored map has an old format, the drift is over the limit, the user picks Regenerate map, an update's agent run fails, or the map has had ten updates in a row and another is due. Ten is a guess; the limit is there so that mistakes can't stay for good.
- **The PR's map comes first.** When a stored map within the drift limit is due an update (or, after ten in a row, a full build), the PR's map is drawn on it as it is, and main's map is brought up to date after that, in the same run. So nobody waits for that update to see the PR's map. With no such map, or on Regenerate map, main's map is built first. The price of drawing first is that this one PR's map can show links that are no longer true; the run's note says so, and once the update has succeeded, running the Cartographer again uses the new map. The update is given the stored map, never the one with the PR's additions.
- **Only main's side feeds it.** The prompt that builds the shared map no longer lists the PR's file names, so they can't steer a map that other PRs' reviews use. Maps stored before this stay in use until they are redrawn.

### When a map is drawn

- **On first open.** In review-fox, a review leaves the Cartographer out until someone opens a diagram in that session (ADR 0007, ADR 0008). After that, the session's later reviews include it. The first person to open a diagram waited for it when this was measured: 64 seconds on 202, and 120 on 203, where the map of main was updated first. Now a map cut from main's shows at once when a usable one is stored.
- **Callers of the review API see no change.** `createReviewApi` still runs the Cartographer in every review.

## Prompt sizes, before and after

Characters in the task file each agent reads first. **Measured**, except where marked: both versions of the code built the prompts for the stored reviews, and no agent ran. "Before" is commit 9efcc80, and its reviewer and slice prompts match what those reviews were really sent, apart from the run's folder name, one heading and the output field ADR 0014 added.

| Agent                     | 202, first review        | 202, later review        | 203                                        |
| ------------------------- | ------------------------ | ------------------------ | ------------------------------------------ |
| Security                  | 106,946 → 20,667         | 137,154 → 36,811         | 113,628 → 64,099                           |
| Performance               | 106,232 → 19,953         | 136,440 → 36,097         | 112,914 → 63,385                           |
| Standards                 | 132,209 → 45,930         | 163,822 → 163,822        | 138,891 → 138,891                          |
| Cartographer, map of main | not run                  | not run                  | 4,716 → 25,740                             |
| Cartographer, PR's map    | 133,283 → 41,456         | 160,954 → 42,553         | 152,033 → 46,588 (estimated)               |
| **With the Cartographer** | 478,670 → 128,006 (-73%) | 598,370 → 279,283 (-53%) | 522,182 → 338,703 (-35%, partly estimated) |
| **Without it**            | 345,387 → 86,550 (-75%)  | 437,416 → 236,730 (-46%) | 365,433 → 266,375 (-27%)                   |

- 202 was reviewed a second time at the same commit. Its sizes are within 110 characters of the first review's, so it is left out of the table.
- Domain ran no agent, because the repo has no domain rules.
- 203 shrinks least because it edits three ADRs. Security and Performance still get the text of those three (46,648 characters), and Standards gets all eleven, as before. 202's later review edits one, so its Standards reviewer gets all twelve. 202's first review only adds one, which doesn't count.
- On 203 the map of main was built from the start before, and is an update now. The update's prompt is longer because it holds the map, but the agent is asked to redraw 8 of 47 components, not to read the whole repo.
- The estimated figure stands in for the PR's map drawn on an updated map of main, which doesn't exist until an agent draws it. It uses the tidied map instead.
- Not counted: the system prompts, which are the same length except for the map of main's (4,913 before, 3,406 for an update), and the PR's diff, which did not change. 203's agents and the reviewers in 202's later review get the diff as separate files. The rest read it with `git diff`, because 202 is over the large-PR limit.

### What it saved

202's first review and 203 were run again on 2026-12-30, at the commits the old reviews ran on. 202 is compared with its two old reviews of that commit. These runs came before Standards got every ADR back, so 203 has a second column: the same runs with Standards' old figures put in. **That column is worked out, not run.**

|                              | 202                   | 203, as run                     | 203 now (worked out)            |
| ---------------------------- | --------------------- | ------------------------------- | ------------------------------- |
| All tokens before            | 2.78M and 2.25M       | 2.72M                           | 2.72M                           |
| All tokens, map drawn        | 1.54M (-45% and -32%) | 1.81M (-33%)                    | 1.68M (-38%)                    |
| All tokens, map never opened | 1.11M (-60% and -51%) | 1.31M and 1.26M (-52% and -54%) | 1.17M and 1.38M (-57% and -49%) |
| Cost, map drawn              | -24% and -28%         | -36%                            | -35%                            |
| Cost, map never opened       | -40% and -44%         | -60% and -59%                   | -59% and -56%                   |

**These are not what shorter prompts save on their own.** The surest part of the saving is not drawing the map, or not building the map of main again. On 203 the old review's map runs used 1.22M of its 2.72M tokens. The closest comparison of the prompts alone is two runs of Security and Standards on 203, on the same day and with the same PR description, where only the code differs: 0.92M tokens on the old code, and 0.85M with titles (-8%, cost -7%). Security used less (417k → 282k) and Standards more (507k → 572k). In 202's two old reviews, six minutes apart on the same commit, the same two used 1.63M and 1.32M. So a gap of 8% is well within what two runs of the same review differ by, and it doesn't show that shorter prompts save tokens on 203.

- "All tokens" is input, cache writes, cache reads and output, as stored with each run. Cost is worked out from them with assumed price ratios: writing to the cache 1.25 times plain input, reading from it 0.1, output 5, and Opus 5/3 of Sonnet.
- "Map never opened" compares with the old reviews, which always drew one.
- There are few runs: one of 202, and two of 203, the second without a map. Runs of the same review differ: the two old ones of 202 are half a million tokens apart.
- They were reviewed as local changes, so the agents got no PR description. The old reviews had one.
- On 203 the map of main was updated, not built again. One of its 47 components came back changed.

### What the reviews found

- **202: more.** 6 suggestions, against 1 and 4 in the two old reviews. They include 4 of the 5 different things those two found.
- **203: less, with titles only.** Three runs each made 1 suggestion, the same one, about a plugin's name. The old review made 4. To rule out other causes, Security and Standards were run twice more with the PR's description: once with titles (the third of those three runs), and once on the code from before this change, which made 3, all from Standards.
- **So Standards gets every ADR when the PR edits one.** Its prompt for 203 is now the same as before this change, apart from the commit id of the snapshot. It was not run again after that.
- Two of the three suggestions posted from the old review of 203 were not found again by any later run, the one on the old code included. So some of the difference looks like chance.

## Turned down

- **Sending the text of ADRs that name a changed file.** On 202 that is 4 of 10 in the first review and 6 of 12 in the later one, so much of the saving would go.
- **A model that picks the ADRs that matter.** It adds a run, and it can miss one too.
- **One agent that explores first and hands its notes to the rest.** It adds a run and more input for everyone, and the reviewers rarely open the same files.
- **Updating the map on every move of main.** It would add a run to reviews where reusing the map costs nothing.
- **Keeping a limit in commits or days.** Neither says how much of the map changed. The 56 commits before 203 changed 32 files.
- **Replacing Claude Code's own system prompt instead of adding to it.** Tried once each way on 2026-12-30 (Claude Code 2.1.358, Sonnet, `claude -p`, the Standards prompt, no output schema). The first message took 11,671 tokens with `--append-system-prompt` and 9,323 with `--system-prompt`. That saves 2,348 a turn, too little for losing the built-in guidance.

## Consequences

- An agent may skip an ADR it needed. The "Names files this PR changes" line is there to make that less likely. Only Standards is spared that risk, and only on a PR that edits, renames or deletes an ADR.
- A repo with no ADRs saves only on the Cartographer. A long `CLAUDE.md` or `AGENTS.md` still goes to every reviewer.
- A PR that edits an ADR saves less: its text goes to every reviewer, and all the others go to Standards.
- A review that needs an update costs more than one that reused the map as it was.
- Programs that choose their own rules: see the note in ADR 0010. Tools that can't run git: see the note in ADR 0011.
