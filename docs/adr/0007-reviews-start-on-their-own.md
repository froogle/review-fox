# ADR 0007: Reviews start on their own

- Status: accepted
- Date: 2026-12-16
- Ticket: #75 (spec #66)

## Context

A session's review needed a click on **Start review**. Every session was reviewed anyway, so the click only added a wait. SPEC §11 said review-fox never acts automatically, which was written for new commits arriving while a session is open.

## Decision

- The session store starts a session's review as soon as the session becomes open (`SessionStore` → `AgentRuns.reviewOnOpen`). It runs what Start review ran: every reviewer, the Cartographer, and the follow-up agent when there is pushback.
- A local session is open once created, so its review starts then. Refresh snapshot stays manual.
- Opening a session that already exists starts nothing.
- The server starts runs, never the browser. Two opens of one PR return the same session, which is built once, so its review starts once however many tabs are open.
- Every agent run stores the head it reviewed (`agent_runs.head_sha`). Runs stored before this have none.
- If the review plan can't be made (for example, git fails to read the base commit), every built-in agent's card shows the error, with Retry.
- The Start review button is gone. Retry on an errored card, and Re-run everything, stay. `POST /api/sessions/:id/review` stays as the server's way to start a review.
- SPEC §11's "never act automatically" now covers only the time while a session is open: new commits then still show the banner and wait for a manual rebase.
- `buildApp` starts reviews only when `reviewOnOpen` is set (`main.ts` sets it), so tests run agents only when they ask for them.

## Consequences

- Each new session costs a full review without asking, about $1.20 at current prices for the four reviewers and the Cartographer.
- A session that never had a review (made before this change) starts nothing when opened again. Re-run everything is shown even with no runs, so it can still be reviewed.
