# ADR 0009: Reviews are reached through one API

- Status: accepted
- Date: 2026-12-28

## Context

review-fox should be embeddable and extensible by other programs: another program should be able to bring it in as a dependency, start reviews, show the comments in its own way, and pick up later review-fox versions with no rework. Before this, the review layer had no front door. `server/app.ts` wrapped the runner and built `AgentRuns` by hand, routes and sessions reached into `server/review/` wherever they needed to, and a review's results came back only as whole runs over the session's SSE stream. Nothing said which model, rules or tokens produced a comment, and nothing stopped a change from breaking a caller.

## Decision

- **One door.** `server/review/api.ts` is the only way into `server/review/` from outside it. `createReviewApi({db, exec, github, home, runner, now})` wraps the runner (concurrency cap, start-up retry), builds `AgentRuns` and returns a `ReviewApi` whose review methods take a stored `Session`; the review plan is built inside. review-fox's own server and routes use it for reviews; the routes reach the session store through `createReviewServer` for what it doesn't offer yet (rebase, rebuild, dismissing a rebase, the busy check, local sessions), the server uses it to recover sessions at start-up and, on close, wait for session creations and rebases still running, and its store starts the review itself when a session is opened, including an open PR session opened again at a new head, once the rebase to that head has succeeded (ADR 0012). The dependency rule `review-reached-through-its-api` (`.dependency-cruiser.cjs`) fails any other import into `server/review/`, test code aside.
- **A comment stream.** `startReview`, `rerunAll` and `startAgent` return a `ReviewHandle`: the runs started, and `events`, which yields one `comment` event per finding and one `agent-ended` per run, then ends when every run has ended (or the API is stopped). Comments are sent once their reviewer's rows are saved, so a comment always matches what is stored. The same `comment` event goes out on the session stream (`subscribe`, and SSE), which the web app ignores. Follow-up runs started by `startReview` and `rerunAll` are not in the handle. `startReview` leaves out agents already running, so a handle covers only the runs it started: its end doesn't mean the whole review is done. A rebase in progress is checked only by review-fox's Re-run everything route (`server/routes/agents.ts`), not by the API or its other start routes, so a review can start against a head that is about to move. All three start methods refuse a session whose stored status isn't `open`, throwing `SessionNotOpen` before anything is started.
- **What produced each comment.** Every `ReviewComment` carries `source`: the `provider` (the runner's name, stored on `agent_runs.provider`), the `model`, the `rules` the reviewer cited (_rules used_, not the _rules sent_ in its prompt, so an empty list doesn't mean no rules were sent), and the run's tokens, or `'unknown'` when the backend never reported any. Tokens are the whole run's, matching phase included: there is no per-comment count. A comment's `body` is the text as it would be posted, title included.
- **A frozen contract.** `server/review/api.contract.test.ts` pins the API as a caller uses it: its exports and methods, the comment events and their `source`, and the calls it refuses; the test file is the full list. Types are pinned as a caller sees them (`toExtend`), so new optional fields don't break it. The `Contract guard` workflow (`.github/workflows/contract-guard.yml`, on `pull_request`) asks GitHub which files a pull request touches and fails when one whose path contains `.contract.` is changed, renamed or removed. New contract files can always be added. It runs on `pull_request` because GitHub blocks `pull_request_target` on public repositories by default, so under that trigger the guard never started; `scripts/workflowTriggers.test.ts` fails if any workflow mentions it again. On `pull_request` the pull request's own copy of the workflow runs, so a pull request that edits the workflow is caught only by review, and `main` requires no approving review today, so nothing forces that review.
- **What the frozen test leans on.** Its own helper, `server/testing/reviewApi.contract.fixtures.ts`, is covered by the same guard. Through it, and directly, it uses these shared helpers, which stay editable:
  - `server/testing/fixtures.ts`: `collect` (imported by the test itself), `makeTempHome`, `makeFixtureRepo`;
  - `server/testing/testApp.ts`: `openTestSession`;
  - `server/testing/fakeGitHub.ts`: `fakeGitHub`, `fakePr`;
  - `server/sessions/sessionStore.ts`: `getSession`;
  - `server/infra/db.ts`: `openDb`;
  - `server/infra/exec.ts`: `exec`;
  - `POST /api/sessions/:id/close` (used to close the session): changing its path or method means a new contract file.

  Changing one of those signatures means adding a new contract file with new helpers, never editing the frozen ones.

## Consequences

- A program can start reviews and read comments one by one without touching review-fox's UI or routes. review-fox's own server starts reviews through it, except the review its session store starts itself when a session is opened, including an open PR session opened again at a new head, once the rebase to that head has succeeded; for the session work the API doesn't offer yet it still reaches the session store (above, ADR 0012). Review data is also read outside the API, for example drafts (`server/drafts/drafts.ts`, joined to the runs and findings tables) and the change map (`server/diagram/sessionDiagram.ts`), so review-fox's own use does not show the API is enough for another program.
- Within one reviewer, comments still arrive together: the agent returns one JSON answer. The contract promises one event per comment, not timing.
- The API takes a stored `Session`. Since ADR 0012 a caller opens PR sessions (`openSession`) and closes any session (`closeSession`) through the API; local sessions are still opened only by review-fox's own route, through its session store.
- A change that would break a caller fails the frozen test, and changing that test fails the guard. The guard's check is required by `main`, so a failing guard stops the merge. Getting past it needs an admin to bypass it when merging, or a pull request that also edits the guard's workflow, which only review catches; `main` requires no approving review today, so nothing forces that review. Reviewers should treat any edit to `contract-guard.yml` as a change to the contract's protection.
- The guard runs only on pull requests. `main` refuses direct pushes from everyone, admins included (their bypass covers merging a pull request), so every change reaches `main` through a pull request the guard runs on.
- A comment reports the rules its run cited. Since ADR 0014 it may also name the one rule it came from, when its reviewer was given that rule.
- A comment is a snapshot taken when its reviewer saved. Later changes are not reported: the user accepting, discarding or editing the draft, or a re-run deleting the reviewer's untouched suggestions, so a comment id from an earlier handle can stop existing.

## Where later work plugs in

Each of these is added beside the frozen contract, never by editing it.

1. **Opening sessions.** Done for PR sessions by ADR 0012: `openSession` and `closeSession` on the API. Local sessions are still opened only by review-fox's own route, through its session store.
2. **Provider per review, and a default.** Done by ADR 0011: `ReviewApiOptions.runner` is optional and defaults to Claude Code through `claude -p`, given `env` (not `server/main.ts`'s `chooseRunner` choice, as first planned), and named `providers` are picked per start with `{ provider }`.
3. **Rule sets passed in.** Done by ADR 0010: optional `reviewers` and `rules` options on `createReviewApi` choose the reviewers and the rules each agent is given.
4. **Per-comment rule.** Done by ADR 0014: a finding may name the one rule it breaks, kept only when its reviewer was given that rule, and the comment carries it as an optional `rule`.
5. **The matching phase's model** (Haiku with Claude Code; the tool's own under `REVIEW_FOX_AGENT_COMMAND`) is not recorded; its tokens are folded into the run's.
6. **A package surface** (`exports` in `package.json`, built JS). Today a caller imports a `.ts` path.
7. **Withdrawn comments.** An event saying a comment was deleted or changed after it was sent, for callers that keep the stream as their list.
8. **Views.** Started by ADR 0013 (a read-only comments list and a comment's map; actions wait for point 7). Comments carry no UI state. Shared views should read from `ReviewHandle` or `subscribe`, not from `server/routes/`.
