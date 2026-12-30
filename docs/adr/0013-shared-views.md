# ADR 0013: Shared views of the comment stream

- Status: accepted
- Date: 2026-12-28

## Context

review-fox should be embeddable and extensible: another program that brings it in as a dependency should be able to show review-fox's comments and a comment's map in its own React app, fed one comment at a time from the review API's comment stream (ADR 0009), and pick up later review-fox versions with no rework. Before this, the drafts list and the map were built into the session screen: their cards, chips and canvas read session state (`useReviewFocus`, the draft queue, the session's SSE stream) wherever they needed it, so nothing could render them outside a review-fox session. ADR 0009's "Where later work plugs in", point 8, set the direction: shared views read from `ReviewHandle` or `subscribe`, never from `server/routes/`.

## Decision

- **React views fed by a feed with no React in it.** `web/views/` holds the shared views. `commentFeed(runs)` (`commentFeed.ts`) is plain TypeScript: it takes the runs a handle started, then `add`s each event, and keeps the comments in order (worst severity first, then file, line, id) and whether the review is still running. `useCommentFeed(feed)` reads it in React. `CommentList` shows the comments; `CommentMap` shows the map around one comment's file, with a badge on each box for the comments on it. Turned down: an iframe page (not fed by the parent, a second screen to keep in step), a mounted bundle first (a second build and shadow-DOM CSS before anyone needs it), data only (no views).
- **Read-only.** The views show comments; they don't accept, discard, edit or post them. Those wait for a "withdrawn or changed" comment event (ADR 0009, later work point 7) and a drafts API beside the review API.
- **review-fox's own screen uses the same parts.** The session screen's draft cards are `CommentCard` (`web/drafts/CommentCard.tsx`) plus the session's own pill, badges and controls; its map under a draft is `FileMap` (`web/diagram/FileMap.tsx`) fed by the session. The views and the session screen share the card and the map, so they can differ only in what each puts around them.
- **Headless by rule.** The views take their data and callbacks as props. Two dependency rules in `.dependency-cruiser.cjs` guard this: `shared-views-stay-headless` follows everything reachable from `web/views/` and fails if any of it uses review-fox's session state (`web/sessionState/`); `shared-views-import-api-types-only` fails if a file in `web/views/` itself imports anything but types from `web/api.ts`. The second rule covers only `web/views/`'s own imports (see Limits).
- **The map comes from the review API.** `ReviewApi.sessionMap(session)` returns `SessionMapView` (`{graph, layout, stale}`) or `null` when there is no map yet, or no such session. `SessionMapView`, `Diagram` and `DiagramLayout` are exported types of `server/review/api.ts`.
- **Their own stylesheet.** `web/views/views.css` loads only what the views need: the size and font tokens (`tokens.css`), the colour themes, and the control, card, map, Markdown and drafts rules. It leaves out `base.css` and `components.css`, so it resets nothing on the parent's `html`, `body` or elements. Size and font tokens sit on `[data-theme]:not([data-theme] [data-theme])` and on `.review-fox-view`, never on `:root`.

## What a parent does

1. Make one feed per `ReviewHandle`: `commentFeed(handle.runs)`. A re-run gives new comment ids, so it gets a new handle and a new feed. The feed replaces a comment it already has by id, but only to drop a repeat of the same event, not to follow a re-run.
2. Send each event from `handle.events` to the page and `add` it to the feed. Before sending an `agent-ended` event, strip its run to `{id, agentKey, status}`: the full run holds error text, the user's typed instructions and cost, which the page doesn't need. A `comment` event, and a run stripped to those three fields, come through `JSON.stringify` and `JSON.parse` unchanged (pinned by `server/review/sessionMap.contract.test.ts`).
3. Render `CommentList` and, for a chosen comment, `CommentMap` with `ReviewApi.sessionMap(session)`. Pass the same `map` object until it changes: the map lays out again only when the map object or the chosen comment's file changes.
4. Import `web/views/views.css` once.

## What is promised

- The exports of `web/views/index.ts`: `commentFeed`, `useCommentFeed`, `CommentList`, `CommentMap`, and the types `CommentFeed`, `FeedEvent`, `FeedRun`, `SessionMapView`, `ReviewComment`. More may be added.
- The props as a caller sees them: `CommentList({feed, onOpenLocation?, theme?})`, `CommentMap({map, comment, feed, onOpenNode?, onOpenLocation?, onOpenSite?, theme?})`. A missing `onOpenLocation` disables the list's file:line chips and the map's "Go to code" buttons; a missing `onOpenNode` or `onOpenSite` leaves the boxes and call sites clickable, and a click does nothing.
- `CommentList` says which reviewers failed: the expected runs (those passed to `commentFeed`) that ended with `status: 'error'`, from `feed.failed()` (or `useCommentFeed(feed).failed`), runs that had already failed when the feed was made first, then the rest in the order they end.
- Each view renders inside one `div.review-fox-view` carrying `data-theme` (`navy` when none is given). `theme` must be one of the theme ids in `shared/themes.ts`; an unknown id renders with review-fox's sizes and fonts but no colours.
- In `CommentList`, a link in a comment's title, body or suggested fix is live only when it is an absolute `http(s)` URL; any other link shows as plain text. `CommentMap` renders no Markdown.
- React 19. A new React major is a new contract.

Two new frozen contract files, under the guard ADR 0009 describes, pin part of this:

- `web/views/views.contract.test.tsx`: the four value exports; the events a parent sends; the `feed`, `map`, `comment` and `onOpenLocation` props; `useCommentFeed` returning `comments` and `reviewing`; and, through the entry, `CommentList` showing a comment's title once with its file:line, severity and body, keeping one card for a repeated id, folding repeats away, keeping an absolute https link in a comment's body live while a relative or protocol-relative one shows as text, and saying "Reviewing…" until every expected run has ended, and `CommentMap` putting a badge on the box holding the comment's file.
- `server/review/sessionMap.contract.test.ts`: `ReviewApi.sessionMap` (no map before the Cartographer has run, its map once the run has ended, `null` for an unknown session, a closed session's map still readable) and comments and stripped runs passing through JSON unchanged.

The rest of "What is promised" is described here but not pinned yet: no frozen test covers it. That includes the failed reviewers, the `div.review-fox-view` root, the `theme`, `onOpenNode` and `onOpenSite` props, what an unknown theme id does, and the link rule outside a comment's body. Ordinary tests cover the failed list, and the `comment-feed` browser check renders the views under two known theme ids.

## Requirements on the parent

- React 19.
- A bundler that takes Vite-style `?url` imports and CSS imported from components: the map loads its layout worker as `elk-worker.min.js?url` (`web/diagram/layout/diagramLayout.ts`) and the canvas imports React Flow's CSS.
- It compiles TSX from review-fox's source: there is no built package yet.

## Limits

- **A comment is a snapshot**, taken when its reviewer saved. A later accept, discard, edit or re-run is not reported. A re-run gives new ids and leaves the old comments in the old feed.
- **`duplicate` is the only state shown**: duplicates go in a closed fold, "1 repeat of earlier comments" or "N repeats of earlier comments". It is the session screen's "suppressed" fold under another name: `duplicate` is true when the draft's state is `suppressed`, a repeat of an earlier draft or of an existing GitHub review thread, resolved or not.
- **A map can be `stale`**: built for an earlier head. The views show it as it is.
- **`file` is unchecked agent output.** The views only show it and hand it back through callbacks. A parent must check it against the repo before reading a file with it.
- **Comment text is agent output, so the views keep only absolute http(s) links live.** A link in a card's title, body or suggested fix stays a link (opening in a new tab) only when its address starts with `http://` or `https://`. Any other link, relative (`/some/path`, `x/y`, `#a`, `?q`) or protocol-relative (`//host`, `/\host`), shows as its plain text, so no link in the views resolves against the parent page's address. An absolute link that names the parent's own host (`https://parent.example/account/logout`) is still live: the views don't know the parent's host, so a parent that needs that closed must do it itself, for example by refusing state-changing `GET` requests. The map's findings popover shows each title as plain text, with no Markdown. review-fox's own screens keep relative links live.
- **Class names are not scoped.** `views.css` brings review-fox's class rules (`.badge`, `.review-card`, `.rows`, …) as they are; a parent must not use those names on its own elements.
- **The HTTP-client rule stops at `web/views/`.** A part a view uses from outside the folder (`drafts/commentParts.tsx`, `drafts/CommentCard.tsx`, `drafts/Fold.tsx`, `ui/where.ts`, `diagram/FileMap.tsx`, the canvas, and what they import) could add a value import of `web/api.ts` and neither rule would fail; the dependency tool can't follow only value imports along a whole chain. Today none of them does.
- **A parent's own `data-theme`.** A parent whose `<html>`, or any other ancestor of the views, carries a `data-theme` attribute gets every custom property in `tokens.css` on that element (`--sp-*`, `--radius*`, `--font-*`, `--fs-*`, `--lh*`, `--grid-size`, `--gear-reserve`, `--autogrow-*`). If its value is also a review-fox theme id, it gets that theme's colours too.

## What the frozen tests lean on

The contract files are frozen; the helpers they use stay editable, except `openReviewSession`'s file, which ADR 0009 froze. Changing one of their signatures means a new contract file, never editing the frozen ones.

- `server/testing/reviewApi.contract.fixtures.ts`: `openReviewSession` (itself frozen, ADR 0009);
- `server/testing/fixtures.ts`: `collect`;
- `web/testing/warmMap.ts`: `warmMap`, which loads the canvas and lays out one map before the map cases, so their timing doesn't depend on a cold load;
- `web/testing/diagramFixtures.ts` and the graphs in `test/fixtures/diagrams/`.

## Consequences

- A parent React app shows review-fox's comments and a comment's map, fed by its own code, with no review-fox session, route or HTTP call in the page.
- review-fox's own screen proves the parts: the session screen and the views render the same card and map.
- Loading `views.css` changes no colour, font or scrollbar outside the views' root, unless the parent page carries its own `data-theme` (Limits); the `comment-feed` browser check (`scripts/smoke/commentFeed.mjs`) proves it on a parent page with its own styles and no `data-theme`.
- Changing the export names, or the `feed`, `map`, `comment` and `onOpenLocation` props, breaks a frozen test, so it is a deliberate decision; the root and the other props are not pinned yet (above).

## Later

1. **A mounted bundle** around these views, if a parent that isn't React appears.
2. **A package surface** (`exports`, built JS and CSS), so a parent need not compile TSX: ADR 0009, later work point 6.
3. **Actions** (accept, discard, edit, post) through the review API, after the "withdrawn or changed" event: a drafts API beside `server/review/api.ts`.
4. **Expand from a shared map** ("Add it to the map"): needs an API method for expanding a node.
5. **Scoped class rules**, so review-fox's card and map rules apply only under `.review-fox-view`.
6. **More leaves on props.** The rest of the session's focus object is still one object every leaf may reach for; the same "props in, the session wires them" split would help the follow-up cards, agent detail and the code pane.
