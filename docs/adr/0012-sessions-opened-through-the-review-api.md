# ADR 0012: Sessions are opened through the review API

- Status: accepted
- Date: 2026-12-28

## Context

ADR 0009 made the review API the one way into reviews, but its methods take a stored `Session`, so a program that wanted to review a PR still had to build review-fox's `SessionStore` itself to open one. That left review-fox only half embeddable: the store is an internal class with many methods no caller should depend on, and review-fox's own app built it beside the API rather than through it. ADR 0009 listed this as the first place later work plugs in.

## Decision

- **The review layer owns the session store.** `createReviewApi` builds a `SessionStore` inside that callers never see. One store per app is needed, because closing, rebuilding and creating a session coordinate through it, so review-fox's own `app.ts` calls `createReviewServer`, which returns both the API (`reviews`) and that same store (`sessions`).
- **`openSession({ repo, pr })`.** `repo` is a path, `pr` a number, `'#7'` or a PR URL (the forms `POST /api/sessions` takes). It returns `{ session, done }` (`OpeningSession`): `session` as stored now, usually still `creating`, and `done`, which resolves once the session has left `creating`, with the session as stored then: `open`, `failed` with an `error`, or `closed`. If the session can't be read once opening ends, `done` gives the session as first returned, marked `failed` with an `error`, and the stored row may differ. `done` never rejects, so a caller that ignores it leaves no unhandled rejection. Opening a PR that already has an open session gives that session, which is also how a caller finds it again after a restart. Before anything else it runs the store's `recover()` (once per store, shared with the app's own start-up pass), which clears sessions an earlier process left half-made.
- **The repo is named by its git top level.** `openSession` runs `git rev-parse --show-toplevel` in the given path, so a relative path, a subfolder, a trailing slash or a symlink all name one `repos` row, made if missing and named after its last folder. A path that is already a row is used as given. A path that isn't a git work tree throws `NotARepo` before any row is written. A bad ref throws `BadPrRef` and a repo with no GitHub remote `NoGitHubRemote`, both after the row is made, so the row stays. There is no scan-roots check: that is a rule of review-fox's own UI, kept in its route.
- **`closeSession(id)`.** The store's close (cancels running and queued runs, removes the worktree, also works on `creating` and `failed` sessions, and gives `closed` again for a closed one), then the session stream's closed event. It gives `undefined` for an unknown id. Closing a session that is still opening makes its `done` give `closed`.
- **Ids, not `Session`.** Both methods take an id or plain values, because a caller closing a session may hold only its id. ADR 0009's "methods take a stored `Session`" stays true for starting reviews.
- **PR sessions only.** Local sessions are still opened through the store, by review-fox's own route.
- **review-fox uses the same door.** `POST /api/sessions` and `POST /api/sessions/:id/close` open and close through `reviews`. The open route keeps its own rule that the repo is one the user opened (404 "Repo not opened"), and the close route its 404 "No such session".
- **A new contract.** `server/review/sessionApi.contract.test.ts` pins, through `createReviewApi` alone, with no HTTP route and no store import: the session exports; open, `done` gives `open`, start a review, read its comment events, close, and starting again throws `SessionNotOpen`; closing a closed session gives `closed`; the same PR opened twice, or as a number, `'#7'` and its URL, gives one session; a PR GitHub doesn't know gives `failed` with an `error`; closing an unknown id gives `undefined`; `'nonsense'` throws `BadPrRef`; a missing path or a folder that isn't a git repo throws `NotARepo`. Types are pinned with `toExtend`, as in ADR 0009. The Contract guard covers it and its helper, `server/testing/sessionApi.contract.fixtures.ts` (ADR 0009 says what that does and does not stop). Through them it uses these shared helpers, which stay editable: `makeTempHome`, `makeFixtureRepo` and `collect` (`server/testing/fixtures.ts`), `fakeGitHub` and `fakePr` (`server/testing/fakeGitHub.ts`), `openDb` (`server/infra/db.ts`) and `exec` (`server/infra/exec.ts`). Changing one of those signatures means adding a new contract file with new helpers.
- **`createReviewServer` is not promised.** `api.ts` exports it only so review-fox's own routes can reach the store for what the API doesn't offer yet (rebase, rebuild, dismissing a rebase, the busy check, local sessions), its server can recover sessions at start-up and, on close, wait for session creations and rebases still running, and its store starts the review itself when a session is opened, including an open PR session opened again at a new head, once the rebase to that head has succeeded. No contract pins it, and it can change or go without a new contract file.

## Consequences

- A program holding only what `createReviewApi` returns can open a PR session, review it, read its comments and close it.
- One home has one opener. A second API, or an API beside a running review-fox, on the same home and database runs its own `recover()` on its first `openSession`, which marks the other's half-made sessions failed and removes their worktrees. The API that opens sessions must be the only store on that database.
- Through `createReviewApi`, opening a PR that already has an open session gives it at its stored head, without asking GitHub for a newer one (review-fox's own app, built with `reviewOnOpen`, rebases it instead). There is no rebase through the API: to review a new head, close the session and open it again, which gives a new id, and the drafts stay with the old one. `api.test.ts` records this; the contract does not, so moving to the new head later is not a contract break.
- There is no shutdown method yet. review-fox waits for background builds in its `onClose` before closing the database; an embedder that closes its database while a session is still opening can have that build write to a closed database.
- Two PR opens in one repo at the same time can fail: both run `git fetch` and then `git rev-parse FETCH_HEAD` (`server/sessions/prSessions.ts`) in the same repo, so one can read the other's `FETCH_HEAD`. This existed before; no test pins it, and it is still open.
- Reopening a PR right after closing it while it was still opening can delete the new session's worktree: the old build's clean-up, once its row is no longer `creating` (`SessionStore` build), doesn't check that the worktree is still its own. This existed before and is still open.
- Closing a failed session after the same PR was opened again removes the new session's worktree: both share one worktree path, and close doesn't check the worktree is still its own. This existed before and is still open.
- A repo row stored at a symlinked path, opened again by its real path, gets a second row: only a path that is already a row is used as given.
- If `recover()` rejects, that result is kept for the store's life, so every later `openSession` on that API rejects too, until a new API is built.
- The worktree path is `<home>/worktrees/<repo name>-<repo id>-<pr>` (2026-12-31; before, it had no repo id, and two repos with the same name and PR number could clash), so two repos never share one. It is the same for every session of one PR, so the hc runner can still clear a terminal left over from an earlier one: it ends a live terminal only when its folder matches (ADR 0002).

## Where later work plugs in

Each of these is added beside the frozen contracts, never by editing them.

1. **Local sessions through the API** (`openSession({ repo, base })`), so review-fox's local route uses the door too.
2. **Rebase, rebuild worktree, dismiss rebase and busy on the API.** Then `createReviewServer` and the routes' direct store access can go.
3. **A shutdown method** for callers with no `onClose` of their own, waiting for background builds before the database is closed.
4. **Close and the build's clean-up check the worktree is still their own**, as a failed build already does, so closing an old session or a build ending after a close can't remove a newer session's worktree.
5. **Splitting `SessionStore`** into the session lifecycle and the step and rebase machinery, once rebase moves behind the API.
