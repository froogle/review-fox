# ADR 0007: Reviews start on their own

- Status: accepted
- Date: 2026-12-16
- Tickets: #75, #77 (spec #66)

## Context

A session's review needed a click on **Start review**. Every session was reviewed anyway, so the click only added a wait. SPEC §11 said review-fox never acts automatically, which was written for new commits arriving while a session is open.

## Decision

- The session store starts a session's review as soon as the session becomes open (`SessionStore` → `AgentRuns.reviewOnOpen`). It runs every reviewer, and the follow-up agent when there is pushback. It runs the Cartographer only when the session already has a map run; otherwise the map waits until someone opens a diagram.
- A local session is open once created, so its review starts then. Refresh snapshot stays manual.
- Opening a session that already exists starts nothing while its PR's head is where the session is.
- Opening an open PR session again (#77: `POST /api/sessions` for its PR, which the home screen's Open sessions list now sends too) asks GitHub for the PR's head. If it has moved, the session is rebased exactly as the Rebase button does (drafts re-anchored, the rest flagged stale), and once the rebase is done the review of the new head starts. No agent re-run is offered, since the review covers it. A failed rebase shows as a failed Rebase does and starts no review. If GitHub can't be asked, or the session's agents are still running, nothing happens and the banner offers the rebase as before.
- The server starts reviews, never the browser. Two opens of one PR return the same session, which is built once, so its review starts once however many tabs are open.
- Opening a diagram is the one thing in the browser that starts a run without being asked to: if the session has no map run, it asks the server to start the Cartographer. Two tabs can't start two, because the server refuses to start an agent that is already queued or working in that session, and the second tab shows the first one's run. The server's routes also refuse to start any agent during a rebase, which would leave its run on the old head. The diagram view says so and offers **Try again**.
- Every agent run stores the head it reviewed (`agent_runs.head_sha`). Runs stored before this have none.
- If the review plan can't be made (for example, git fails to read the base commit), every built-in reviewer's card shows the error, with Retry. So does the Cartographer's if the session already has a map run.
- The Start review button is gone. Retry on an errored card, and Re-run everything, stay. `POST /api/sessions/:id/review` stays as the server's way to start a review.
- SPEC §11's "never act automatically" now covers only the time while a session is open: new commits then still show the banner and wait for a manual rebase, which starts no review. The screen never changes under the user; it changes only when they open the session again.
- `buildApp` starts reviews only when `reviewOnOpen` is set (`main.ts` sets it), so tests run agents only when they ask for them. It leaves the map out of a review only when `mapOnRequest` is set, which `main.ts` also does.

## Consequences

- Each new session costs a full review without asking, about $1.20 when this was decided. That figure was for the four reviewers and the Cartographer, so it included the map, which is now paid for only once a diagram is opened.
- A session that never had a review (made before this change) starts nothing when opened again at the same head. Re-run everything is shown even with no runs, so it can still be reviewed.
- Opening a PR session from home waits for one GitHub call (the PR's head) before the screen shows.
- Each reopen after new commits costs another review. Its reviewers look only at what is new since the last reviewed head (#79).
