# ADR 0010: A calling program chooses the reviewers and rules

- Status: accepted
- Date: 2026-12-28

## Context

ADR 0009 gave review-fox one front door, `server/review/api.ts`, and left a seam for rule sets passed in (its item 3). Until now a review always ran the same set: the built-in reviewers (`REVIEWERS`) plus the repo's `.pr-review/reviewers` files, each given the rules `discoverRules` found at the base commit (the repo's own files and the bundled defaults). A program embedding review-fox could not drop a reviewer, add its own, or change the rules one is given.

## Decision

- **Two options on `createReviewApi`.** `ReviewApiOptions` gains two optional functions, both exported from `server/review/api.ts` with the types they use (`ChooseReviewers`, `ChooseRules`, `Reviewer`, `Rule`, `ReviewerRules`, `ReviewersError`):
  - `reviewers?: (shipped: Reviewer[], about: { session }) => Reviewer[] | Promise<Reviewer[]>`. `shipped` is a copy of what review-fox would run: the built-ins plus the repo's reviewer files; editing it in place changes nothing outside this call. Reviewers it returns are run as given. The Cartographer always runs and is not in the list.
  - `rules?: (shipped: ReviewerRules, about: { agentKey, session }) => ReviewerRules | Promise<ReviewerRules>`. `shipped` is a copy of what that agent would be given. What it returns is put in the prompt and stored as the run's _rules sent_, so the two always agree. The caller sets `missing` too: any agent whose rules have `missing` set is not run; its run ends done with `missing` as the summary. Domain's shipped rules set it when the repo has no domain rules, so a caller that gives domain rules returns `missing: null`.
- **A function of the shipped set.** One option covers dropping (filter), adding (append) and replacing (return your own). Because it is handed what review-fox ships, a caller that only drops or adds picks up later changes to review-fox's own reviewers and rules with no rework. Plain lists were turned down: "everything shipped except X" would mean copying the shipped set.
- **Per API instance, not per start.** `reviewOnOpen` is called by the session store with no options, so a per-start option would miss it. Each function gets the `session`, so a caller can still vary its answer by repo or PR. A reviewer the caller drops is not in the plan, so `startAgent` for its key resolves `undefined`, as for any unknown key.
- **One place builds the plan.** Both functions run inside `reviewPlan`. `createReviewServer` (which `createReviewApi` calls) builds every plan with one function, and hands that function to `AgentRuns` as `AgentRunsDeps.planFor` for `reviewOnOpen`. So every path that builds a plan sees the same set: `startReview`, `rerunAll`, `startAgent`, `reviewOnOpen`, `setup` and `diffSize`. With neither option, a review runs the same agents with the same rules as before; only the rules heading in the prompts changed (`## Review rules (trusted)`).
- **A caller's reviewer is a prompt.** It is a `Reviewer` (`kind: 'reviewer'`, `key`, `name`, `model`, `guidance`): run by the same runner, with the same output as a built-in. Its `guidance` is the editable part of its system prompt. Reviewers that run code are not supported.
- **Checks on what `reviewers` returns.** Each reviewer must have `kind: 'reviewer'`, a key that passes the same check as a repo reviewer file's (lowercase letters, digits, `-` or `_`), a key that isn't the Cartographer's or follow-up's, and a key no other reviewer in the list has. Any failure throws `ReviewersError` and the plan isn't built. A key is stored in `agent_runs.agent_key` and used in `/agents/:key/run`, hence the check.
- **Same key as a shipped reviewer.** A caller reviewer whose key is already in `shipped` is a duplicate while the shipped one is still in the list, and fails. To replace a shipped reviewer, or to guard against a later built-in or a repo file taking your key, filter by your own keys before appending:

  ```ts
  reviewers: (shipped) => [...shipped.filter((r) => r.key !== mine.key), mine];
  ```

- **Prompt overrides.** Any reviewer not defined by a repo file can have its prompt edited in review-fox's prompt dialog, a caller's included; the override is stored per repo and key. A stored override beats a caller reviewer's `guidance`, as it does a built-in's. A repo file reviewer is still edited in its file. A reviewer counts as defined in its repo file when its key and `guidance` match that file's, so a caller's copy with another model is still edited in the file, while a copy with the caller's own `guidance` is the caller's. A repo's `.pr-review/config.json` may name a caller reviewer's key (to change its model, say), and naming a shipped reviewer the caller dropped is not an error. Such a config works only inside that program: plain review-fox reports the key as unknown and the review fails, as for any unknown key.
- **When each function is called.** Neither has a cache or a time limit; answer quickly, or cache on your side.
  - `reviewers` is called once per plan build: once per `startReview`, `rerunAll`, `startAgent`, `reviewOnOpen`, `setup` and `diffSize`.
  - `rules` is called once per agent key in the plan (each reviewer, the Cartographer and follow-up), all together, the first time a run's brief or the pushback check needs the review context. `setup` and `diffSize` never need it, so they never call `rules`.
- **Errors.** The two functions fail in different places:
  - A throw from `reviewers`, or a `ReviewersError`, makes the plan fail: `startReview`, `rerunAll`, `startAgent`, `setup` and `diffSize` reject, and `reviewOnOpen` records failed runs for the built-in reviewers and the Cartographer, as it does for any plan failure. review-fox's own server passes no options, so its routes don't map `ReviewersError`; an embedding program that puts `setup` or `diffSize` behind its own routes sees a rejection.
  - A throw from `rules` does not fail the plan. `setup` and `diffSize` succeed. `startReview`, `rerunAll` and `startAgent` return a handle, and every run they start ends in error with `Could not gather PR context: ` and the thrown message. `startReview` and `rerunAll` start no follow-up run; `startAgent` for follow-up starts one, which ends in error like the rest. `reviewOnOpen` starts a review as `startReview` does, and it ends the same way.
- **The caller owns the size of its rules.** review-fox truncates the rules it discovers; the rules a caller returns go in the prompt as they are.
- **Rules and `guidance` are trusted prompt text.** What `rules` returns goes in the prompt under the trusted rules heading, outside the `<untrusted-pr-content>` fence, as it is: rule names and content are not escaped. A caller reviewer's `guidance` goes straight into its system prompt. So never build either from the PR head, `session.worktreePath` (a checkout of the code under review) or PR text; read repo files at `session.baseSha`, as review-fox does for its own rules (ADR 0001).
- **New fields stay optional.** Later fields on `Reviewer`, `Rule` and `ReviewerRules` will be optional, so a caller that builds them today keeps compiling.
- **A second contract test.** `server/review/sources.contract.test.ts` pins this, and the Contract guard (ADR 0009) freezes it like the first. Its only import from `server/review/` is `./api`. It pins: the exports and the option types (`toExtend`, as ADR 0009's test does); no options gives the four built-ins and the Cartographer; a dropped reviewer gets no run; an added reviewer runs on its own through `startAgent`; in a review its `guidance` is in its system prompt and its findings arrive as `comment` events on the handle; filtering `shipped` by key before appending replaces a shipped reviewer of that key; a dropped rule, an added rule and a full replacement each show in the prompt and in the run's _rules sent_; domain runs once given rules with `missing: null`; `reviewOnOpen` uses both options; a `rules` that throws leaves `startReview` resolving, ends every run in error with its message and starts no follow-up, while `setup` and `diffSize` still resolve; a bad key, or a shipped key added again, makes `startReview` reject with `ReviewersError`. The `Reviewer` and `Rule` it builds use only today's fields, so a new required field fails it.
- **What the new contract test leans on.** Its fake runner is its own, in the test file; no new helper was added. It reuses, unchanged:
  - `server/testing/reviewApi.contract.fixtures.ts` (frozen by ADR 0009): `openReviewSession`, and the fixture repo and session it opens;
  - `server/testing/fixtures.ts`: `collect`.

  Changing one of those means adding a new contract file with new helpers, never editing the frozen ones. The fixture repo has no `.pr-review/config.json` and a fixed base commit, so a repo config naming a dropped reviewer is tested in `server/review/plan.test.ts` instead.

## Consequences

- A program can run its own reviewers and rules beside review-fox's, or instead of them, with one function each and no fork of review-fox.
- Every plan build calls `reviewers`, so a slow `reviewers` slows `setup` and `diffSize` as well as starts. A slow `rules` delays only the start of the runs' agents.
- When a plan can't be built on open, the failed runs recorded are for the built-in reviewers and the Cartographer, whatever set the caller chose: the chosen set is unknown at that point, since choosing it may be what failed.
- A comment still reports the rules its run cited, not the one rule it came from (ADR 0009 item 4 is not built).
