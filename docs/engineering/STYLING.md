# Styling

Dark, dense, node-editor look (deep navy dot-grid canvas, rounded cards with an icon tile, luminous aqua accent). Styles are global. The shared sheets are `web/styles/tokens.css` (size and font tokens), `base.css`, `controls.css`, `components.css` and `cards.css` (shared element and class rules; read the file). The other sheets sit beside the code they style (`web/diagram/diagram.css`, `web/ui/markdown.css`, …). `web/styles/index.css` is the import order: add a new sheet there, and check what overlaps before you reorder its lines. Not loaded through it: the colour themes (`web/styles/themes.css`), which `web/main.tsx` imports after it; the Monaco sheets (`web/code/diffTheme.css`, `draftLines.css`) and React Flow's own sheet (imported by `web/diagram/DiagramCanvas.tsx`), which load with the editor and the diagram canvas; and `web/views/views.css`, the shared views' sheet for a parent app (ADR 0013). No CSS modules or CSS-in-JS. Use the tokens and classes below; don't add new colours or sizes in components. The one exception is the pixel fox ("Illustrations", below).

## Elements and rows

- **Element defaults** do most of the work: body, headings, links, `button` (default), `button[type=submit]` (primary), inputs, `code`/`pre`, tables, scrollbars, `:focus-visible` ring. `role="status"` renders as an amber notice and `role="alert"` as a red one.
- **Row lists** (`ul.rows` of `<li><button>`) render as a bordered block of dense clickable rows; `aria-current` marks the selected row. Add `card-grid` (+ `repos` / `prs` / `sessions` for the icon) for a card grid instead; `file-rows` makes rows monospace. Styling never keys on `aria-label`, which is only for accessibility (and tests).

## Themes and font scale

- 12 colour themes (#27), each a `[data-theme="<id>"]` block in `web/styles/themes.css` defining every colour token below as `#rrggbb` (Monaco appends alpha to them, `web/code/diffTheme.ts`). No theme block sets `:root`: `web/index.html` sets `data-theme` before first paint, `navy` when nothing is cached
- `data-theme` sits on `<html>`; an element with its own `data-theme` (the settings swatches) renders in that theme
- A new colour token goes in **every** block.
- A new theme is a block in `web/styles/themes.css` plus an entry (id, name, dark or light) in `shared/themes.ts`, the list the settings panel shows and the server checks a saved theme against.
- `--shadow` is the box-shadow colour (black on dark themes, a slate on light ones), used as `color-mix(in srgb, var(--shadow) N%, transparent)`; no stylesheet hard-codes a colour or falls back on a defined token (checked in `web/styles/themes.test.tsx`).
- `npm test` checks WCAG AA contrast for text, status, severity, diff and code tokens on their surfaces (`web/styles/contrast.ts`), including the code colours and draft outlines on the diff editor's inserted-line wash and the changed-characters wash stacked on it, blended at the alphas in `web/code/diffWash.ts` (the single source of the wash alphas, as Monaco paints them). The contrast check lives in that test (`web/styles/themes.test.tsx`).
- Size and font tokens live in `web/styles/tokens.css`, on `[data-theme]:not([data-theme] [data-theme])` (the outermost themed element; the `:not` skips the settings swatches, which carry their own `data-theme`) and on `.review-fox-view` (the root of the shared views, `web/views/`, which may sit inside a parent page's own `data-theme`). Never on `:root`: the shared views' stylesheet (`web/views/views.css`, ADR 0013) must set nothing outside their root, unless the parent page carries its own `data-theme` (ADR 0013, Limits).
- **Font scale**: `--font-scale` (on `<html>`, 0.8–1.5) multiplies every `--fs-*` token (and `--fs-read`); Monaco's `fontSize` follows it. Sizes written as raw px don't scale, so use the `--fs-*` tokens for text, and multiply a length that has to fit text by `--font-scale`: `calc(120px * var(--font-scale))`.

## Tokens

- Surfaces `--bg --surface --surface-raised --surface-hover --border --border-strong`
- Text `--text --text-strong --text-muted --text-faint`
- `--accent --accent-strong --accent-bg --on-accent`
- Agent status `--status-working` (amber) `--status-pass` (green) `--status-blocker` (red) `--status-error` (grey)
- Severity `--sev-blocker --sev-major --sev-minor --sev-nit`
- `--on-diff --off-diff`
- `--added --removed`
- `--draft-on --draft-off` (draft line marks in the diff editor)
- `--code-text --code-bg` (inline `code`), `--code-symbol` (file references)
- `--grid-dot --grid-size --connector` (diagram edges)
- Spacing `--sp-1`..`--sp-6` (4/8/12/16/24/32px)
- `--radius-sm --radius --radius-lg`
- `--font-sans --font-mono` (code, `pre` and text boxes turn ligatures off, so `===` stays three signs)
- `--fs-xs --fs-sm --fs --fs-md --fs-lg --fs-read`, `--lh-read`, `--font-scale`
- `--gear-reserve` (the space kept free at the right of the update banner, and of a plain page's brand row, for the settings gear; the page itself keeps even margins). It adds up the gear's 36px, its `--sp-3` inset from the page column's right edge, and a `--sp-4` gap. The gear (`.settings-dock`) sits at the top right of the 1600px page column, level with the brand line, not at the window's edge, and the banner keeps that spot free

## Colour classes

- **Colour classes** `status-working|pass|blocker|error`, `sev-blocker|major|minor|nit`, `on-diff`, `off-diff` set `--c`, which `.badge`, `.dot`, `.card` and `.accent-left` pick up. E.g. `<span class="badge sev-major">major</span>`.

## Card

- Agent cards, diagram nodes: `<div class="card status-working"><span class="card-icon">S</span><span class="card-body"><span class="card-label">Security</span><span class="card-sub">12k tokens</span></span></div>`.
- `.card-sub.card-warning` (amber) for a note on a finished run, such as a failed duplicate check
- `aria-current` for the selected one. Works on `<button>`.

## Layout and utility classes

- `.canvas` (dot-grid area, e.g. the diagram)
- `.panel` (bordered box)
- `.modal` (with `.panel`, on a native modal `<dialog>`: its frame and `::backdrop`; the post review, Start review and Updating dialogs, and the "Leave this screen?" question)
- `.drawer` (a full-height side drawer over the main area, next to the rail; width, padding and z-index come from its own class, `.agent-drawer`, `.prompt-dialog` or `.rerun-dialog`, z-index 20; each has a ✕ at its top right, `.agent-drawer-close`; the instructions and re-run drawers also close on Esc, and their ✕ is titled "Close (Esc)")
- `.row`, `.stack` (on a `form` too: one full-width column)
- `.grow`, `.truncate`, `.truncate-start` (cuts at the start, keeping a path's tail: repo paths)
- A changed file in the rail is a `.file-path`: the folder dimmed (`.file-folder`), its first part kept and the rest cut from the front as room runs out, then the file name (`.file-name`) whole; the full path is the row's tooltip (a rename's is `old → new`), and screen readers get the status word and full path from a `.visually-hidden` span
- `.mono` (code, SHAs, paths)
- `.visually-hidden` (off screen but read by screen readers: text a sighted user gets from the layout, such as a changed file's status word and full path)
- `textarea.autogrow` (grows to fit its text up to `--autogrow-max`, 60vh, then scrolls; still resizable: post review, a draft's Edit box and its fix box, the new-draft box, the reply box). Inside the draft editor (`.draft-editor`) the cap is `--autogrow-in-card-max`, 28vh, so both boxes and Save/Cancel fit in the card and stay above the drafts footer, finished line included. The fix box's cap is less by two lines and a gap, room for its hint above it
- `.muted`, `.faint`
- `.btn-primary`, `.btn-subtle`, `button.danger` (red outline: the button that throws something away in an inline confirm)
- `.segmented` (a switch: a group of `aria-pressed` buttons, `web/posting/posting.css`): Write / Preview, Drafts | Diagram, a draft's Code | Diagram
- Outline icons: `<Icon size strokeWidth>` (`web/ui/Icon.tsx`) with the shapes, on a 16x16 grid, as its children. It takes the text's colour and is hidden from screen readers, so the button around it needs the label. The settings gear is a filled icon and doesn't use it.

## Repo screen (`web/home/RepoStart.tsx`)

- Plain pages (home, a repo) are a `main` up to 1600px wide, centred in the window.
- On the home screen the "Scanning … · depth N · Change · Refresh" line puts the same space either side of each dot (`.scan-dot`), and Change and Refresh keep room around their highlight without covering a dot.
- A `.btn-subtle` "All repos" button back to home at the top, then `.repo-head` (name and path left, the "Review my changes" button right; it shows the local review's form in a `.repo-panel`)
- The search is a `.pr-search` strip (raised, bordered): the search box, Search and a `.btn-subtle` Clear search at the end while results show.
- Each PR list (and the search results) is a `.repo-panel` with its heading, a `.pr-count` "Showing 100 of N" when capped, and the PR cards; a PR with an open session has a `.badge.status-pass.pr-session`.
- Picking a PR with no open session shows `.start-review`, a small modal `<dialog>` (`web/home/StartReview.tsx`) naming the PR and its size, with Start review and Cancel; a PR with an open session opens it straight away. A PR URL pasted in the search is looked up first (`/api/prs`) and then handled the same way; a failed lookup shows its error and starts nothing.

## Loading, empty and error states

- `<Spinner />` (`web/ui/Spinner.tsx`). Inherits text colour.
- Step progress: `<ol class="steps">` with `<li class="step-done|step-active|step-pending|step-failed">`; put `<Spinner />` first inside the active step.
- A button that runs something: `useAction(fn)` (`web/ui/useAction.ts`) gives `{ pending, error, run }`. `run` never rejects, so show `error`.
- Skeleton rows while a list loads: `<Skeleton label rows />` (`web/ui/Skeleton.tsx`).
- `.empty-state` (a `<strong>` headline, then what to do next)
- `<ErrorState title error onRetry? />` (`web/ui/ErrorState.tsx`): the announced `.error-state` box with what failed, the error and Retry. A box with other content writes the class itself, with `role="alert"`.
- With `prefers-reduced-motion`, all animation stops (spinner shows as a static arc), so always pair a spinner with text. Animation driven from code asks `prefersReducedMotion()` (`web/ui/prefersReducedMotion.ts`).

## Illustrations: the pixel fox

- `<Fox sprite scale? across? />` (`web/ui/Fox.tsx`) draws a pixel fox as an `aria-hidden` SVG of squares (`shape-rendering: crispEdges`), so always keep the text label beside it. Its frames are letter grids in `shared/foxSprites.ts` (`FOX_BLINKER`, `FOX_SNIFF`, …); the server's startup banner (`server/foxBanner.ts`) and the favicon (`web/favicon.svg`, checked against the face in `web/ui/Fox.test.tsx`) draw the same face.
- **Colour exception**: the fox carries its own fixed palette (`FOX_PALETTE`: orange, dark orange outline, cream, near-black, plus snow, shade and dirt for props). It is an illustration, not UI chrome: the dark outline keeps it readable on dark and light themes, so it has no per-theme tokens and is outside the contrast check. Nothing else may use these colours.
- Sizes: `scale` is a whole number (2 by default; 1 in the session header, 4 for the short, wide Sniff) so pixels stay even. `across` puts it in a `.fox-lane` and trots it across (posting).
- One `requestAnimationFrame` loop drives every fox on the page; it stops while the tab is hidden, and under `prefers-reduced-motion` a fox shows its first frame only.
- Where each one appears: the brand mark (`<Brand />`, home, repo page and session header), Dig (creating a session), Sniff (`ReviewProgress` in the drafts list while agents run and there are no drafts yet), Blinker / Happy / Sorry / the still face (agent card tile, `.agent-tile`: working, no blockers, error, no rules to check; the tile is 44px at every rail width with the fox in its top left, its `data-state` sets the look (no rules: dashed and faded), and `.agent-initial` puts the agent's initials on its bottom-right corner, covering none of the fox; no two tiles in the rail show the same initials (clashing names take their first two letters, then a later letter that sets them apart); a blocker shows the agent's initials, no fox; initials are worked out per agent key over every run, blocker tiles included, so they don't change when an agent finishes), Happy again (the "Review finished" line over the drafts footer once every agent has finished and the drafts have loaded, when no reviewer failed; Sorry there when one did), Sleeper (no findings), Map (drawing the map), Ponder (Explain and node chat), Shake (re-run everything), Perk (new commits), Carry then Hop (posting, review posted), Peek (empty states), Tilt (a filter or search with no match). No fox reacts to a blocker.

## Markdown

- Render agent output and GitHub comments with `<Markdown>` (`web/ui/Markdown.tsx`; `inline` for titles, `language` for fences without one).
- It treats content as untrusted: no raw HTML, no images, only http(s)/relative links. `absoluteLinksOnly` keeps only absolute http(s) links live and shows the rest as text; the shared views in `web/views/` set it.
- Code is highlighted with highlight.js classes coloured from the tokens.
- Body text uses `--fs-read`/`--lh-read`; inline code `--code-text`/`--code-bg`; bare file references and `path:line` (a jump link with `jump`) `--code-symbol`.
- A file link (`.ref-link`) is an `<a role="button">`: a `<button>` can't wrap with the text around it.

## Review cards

- Drafts in the queue, findings in agent detail; a draft is `web/drafts/DraftCard.tsx` (a `CommentCard.tsx` plus the session's pill, badges and controls), a follow-up `FollowUpCard.tsx`, the parts any card uses in `web/drafts/commentParts.tsx` (no session state, so the shared views use them too), the parts that read the session (`ReviewCardHead`, `StatePill`, `Location`, `OpenInCodeView`, `ReviewBody`) in `web/drafts/ReviewCard.tsx`, a draft's actions in `web/drafts/DraftControls.tsx`.
- `.review-card.sev-*` with `ReviewCardHead` (severity badge, title, state), `.review-card-meta` (`Location` file:line chip that jumps to code), `ReviewBody` (Markdown, "Show more" when long) and `SuggestedFix` (Markdown; a fix that is bare code rather than prose or fenced Markdown shows as a code block)
- The severity edge is the card's left border; the current draft is an outline ring outside it.
- Decided suggestions (accepted/discarded) roll up to `.review-card.rolled` (badge, title, state, chevron, small file:line) until clicked open (Edit / Undo)
- A draft's Edit (`.draft-editor`) has the title in its own box over the body, and saves them as the `**title**` line and the body, as stored and posted. Save also accepts the draft and moves focus on, as Accept does. Escape cancels; with typed changes, Cancel or Escape first asks in a `.draft-discard` group (Throw away edits / Keep editing). An edit in progress is kept in sessionStorage per session and draft (`web/sessionState/draftEdits.tsx`), so a reload reopens it; saving or throwing it away forgets it.
- The queue (`web/drafts/DraftQueue.tsx`, its folded groups `Fold.tsx`) lists undecided suggestions, then yours, then a folded `.decided-drafts` "Decided (N)" group, then "Posted (N)" and "N suppressed" groups of the same kind (each suppressed draft beside what it repeats, with Restore)
- Follow-ups (#23) are listed apart under "Follow-ups (N)": a `.badge.origin-follow-up` badge, the GitHub thread inline as a `.follow-up-thread` list of `.review-thread-comment`s (the answered reply marked), a link to the thread, and the usual actions.
- A decision makes the next undecided suggestion current (focused; in the code view, the code follows); with focus in the drafts list `a` / `d` accept / discard and `j` / `k` move.
- A draft's actions sit together on the left: Accept, Edit, Discard.
- Clicking a card selects it. In the list, a file:line chip or `path:line` link opens the full-screen code view there (#78).
- A file:line chip or `path:line` link clicked again while the code shows that line closes the code (`aria-expanded`): in the code view's margin, or beside the map.
- A `path:line` link in a draft's text marks its target line (`.rb-link-target`, `web/code/draftLines.css`) and shows that draft, open, in the code view's margin beside the line (`Reveal.from`).

## Monaco

- Inline diff (`web/code/DiffEditor.tsx`) with the `review-fox` theme (`web/code/diffTheme.ts`, built from the current theme's tokens, `vs` base for light themes and `vs-dark` for dark; call `defineDiffTheme()` before mounting any Monaco editor, pass `theme={DIFF_THEME}` and `fontSize: monacoFontSize()`).
- The theme is redefined, and every editor's font resized, whenever `<html>`'s `data-theme` or `--font-scale` changes.
- Inserted code tinted `--added`, removed lines faint grey (`web/code/diffTheme.css`).
- Every editor gets `language={languageFor(path)}` (`web/code/monacoLanguage.ts`, extension/filename map; ERB highlights as HTML); add a language there, not per editor.
- Workers come from `?worker` imports in `MonacoEnvironment.getWorker` (`DiffEditor.tsx`); Monaco's default worker URLs don't survive the production build.
- After touching Monaco setup run `npm run smoke:monaco`.

## Session shell

- `.session` grid (`.session-header`, then `.session-body`: `.session-rail` and `.session-center`). In the header a `.session-mark` "#" tile links to the PR on GitHub (labelled, with a tooltip; left out of a local session), then the PR title: the Large PR pill is short (the warning is its tooltip), `.session-meta` (repo and SHAs; the worktree path is its tooltip) only takes the room left over, and hides whole rather than show a stub when that is under `12ch`.
- An agent card (`.agent-card`) keeps one row at every rail width: Retry and Instructions are small icon buttons (`.agent-card-actions`, labelled, with a tooltip) stacked at its right, beside the name and status, which wrap rather than cut.
- `.session-center` holds `.session-views` (the Drafts | Diagram switch, a `.segmented` group, hidden in the code view) over `.session-main`
- `.session-main.view-comments` shows `.session-drafts` (the drafts list, `.session-drafts-body`: every draft card, its heading, count line and tab bar fill the panel less its `--sp-3` padding, with no width cap, whether a draft's code or diagram is open or not; a follow-up draft fills its thread card; a draft's prose runs up to 100ch; with `.session-drafts-footer` for posting, the same width); `.session-main.view-diagram` shows the map, split with `.code-pane` when a box is open (`.split`). The list stays mounted (`hidden`) under the map and the code view; the map, once shown, stays mounted under the list.
- `.agent-drawer`
- `.rerun-dialog` (the Re-run everything confirm, #58): a drawer beside the rail, like an agent's details, so it never pushes the agent cards down. Only one of the re-run confirm, an agent's details and its instructions is open at a time; opening one closes the others.
- `.post-dialog` (the post-review modal `<dialog>`; `.post-actions` pins the posting status, error and buttons to its bottom edge)
- `.prompt-dialog` (an agent's instructions, #121: the ✕ at the top right, then `.prompt-body`, which scrolls and holds the `.prompt-fixed` read-only text around the `.prompt-editable` textarea and the muted line saying where saved instructions apply, so Save, Reset to default and Cancel stay in view below it)
- `.code-pane` (+ `.code-pane-resize`, `.code-tab`)
- `.rail-open` on `.session` picks the columns; a closed rail shows a `.panel-tab`, a 20 by 96px icon tab on the main area's edge. The header's `.panel-toggle` shows its icon and the words "Agents & files" (`.panel-words`), hidden when the header is under `48em`. Under `100em` the header hides the brand name (`.brand-words`, the fox stays) and the Back button's words (`.back-words`; its tooltip and screen-reader name stay)
- `.update-banner` is the update notice across the top of every screen (`web/update/UpdateBanner.tsx`), and the "Update finished" bar (the result, or that it has finished, and Reload) that replaces the Updating dialog after Stay on the post-update reload. Its right padding keeps the gear's spot at the page column's right free, using the same `max()` as `.settings-dock`
- `.update-overlay` is the Updating modal `<dialog>` shown while an update applies
- `.credit` is the centred "© 2026, Peter Wright · GitHub" line at the foot of the rail (and of the home screen, `main.home`), drawn by `<Credit />` (`web/ui/Credit.tsx`)
- Resize handles are `.resize-handle` (+ `.rail-resize`, `.code-pane-resize` for placement). The rail's handle sits above the drawers over the main area, so it can still be dragged while one is open.
- `--rail-w` is the chosen width (set inline once resized; by default it grows with the window and the text size, and its agent names and statuses wrap rather than cut); anything placed by the rail's width uses `--rail-fit`, the same width capped to the window. `--margin-w` is the code view's draft margin.
- Code view: `.session-main.full`, `.code-editor-row` (editor + `.draft-margin`, with `.draft-margin-elsewhere` above for drafts off the shown lines). Every editor wraps long lines; going to a line puts it near the top, so its draft card starts at the top of the margin.
- `.review-card.current` marks the current draft; on narrow cards the badges sit above the title
- `.draft-expansion` is a draft's Code | Diagram switch (a `.segmented` group). `.draft-expanded` is what an expanded draft shows inside its card (clicks in it don't select the card); `.draft-code` is its code (#80), the draft's lines and 3 around them, 8 to 24 rows, always ending on a whole line (`web/code/fitRows.ts`); its "Open full file" (`.draft-open-full`) is at the end of the switch's row, over the code's corner; `.draft-diagram` is its diagram (#81): the frame is as tall as the map fitted to its width (`--map-h`, 200px up to 560px or 60vh) so the list scrolls past, framed like the map: centred along each side it fits, and never zoomed out past the readable floor (the edge arrows pan instead)

## Supported width

The session view works from **1024px** wide with the rail open, at up to 150% text (#5): the drafts list (with a draft expanded to show its code, #80), the map with a box's code beside it, and the full-screen code view (#78). All of it is CSS, with no resize code.

- The main area keeps 480px and the rail at least 222px times the text scale, so agent cards keep 80px for their names at any text size (#156; `--rail-min`, and `MIN_RAIL` in `web/session/sessionPanels.tsx`, the drag limit). The CSS pair (`--main-min`, `--rail-min` in `web/session/session.css`) and the TS pair (`MIN_MAIN`, `MIN_RAIL` in `sessionPanels.tsx`) hold the same numbers and change together. The rail is drawn at `--rail-fit`: `--rail-w` capped so the main area keeps `--main-min`, never under `--rail-min`. The saved rail width is left alone, so it comes back in a wide window. Whenever the rail's floor and the main area's 480 don't both fit, the area below the session header scrolls sideways.
- A main area under 600px (a rail saved wide) can't hold the map (240) and the code (360): the code covers the map, which stays mounted and reframes itself when shown again (`@container session-main`).
- The code bar follows the pane's own width (`@container code-pane`), in `em` so larger text switches sooner: under `43em` (560px at 100% text) the file tabs get their own row and the words "GitHub comments" go; in the code view that happens under `85em`, and under `56em` the changed-file picker gets a row too.
- After touching the session shell, the code bar or the review cards run `npm run smoke:layout`, and look at its screenshots. It also covers the re-run confirm and progress, the instructions dialog, the header gear, the home screen's scan folders line and PR #82's real map (`test/fixtures/diagrams/pr82.json`, page query `pr82map`). `scripts/smoke/fox.mjs` checks the initials badge against the fox's drawn pixels.

## Diagram

- `<section class="canvas diagram">`
- Nodes are `button.card.diagram-node` (`.changed` = accent ring + glow, `aria-current` = open in the split) with a `.diagram-expand` (+) button when the map can expand (not in the shared map, `web/views/CommentMap.tsx`) and a `.diagram-chat` (💬) button when it offers chat (not in a map around one file, `web/diagram/FileMap.tsx`) (`.has-chat` keeps it shown with a `.dot.diagram-chat-dot` in `--accent` when the node has a chat thread)
- `.diagram-toast` floats a message over the map: expansion progress, the Cartographer's news and layout errors. On the main diagram they go inside `.diagram-toasts` (`web/diagram/SystemDiagram.tsx`), which stacks them and turns off each one's own positioning; put a new toast there, or it overlaps the others.
- Zoomed out, map text grows so it stays readable (about 10px on screen down to the fit floor): `DiagramCanvas` sets `--far` (`textScale`, `web/diagram/layout/edgeLabels.ts`, 1–2) from the zoom, which card, group, lane and link labels multiply by, and link labels are cleared at that size. One type scale for every box: `--map-name` (card, collapsed group and group names) and `--map-detail` (kinds, a collapsed group's counts, finding count badges). Below 0.8 the `.far` canvas shows a card's name only (no icon or kind). A collapsed group's counts wrap onto a second line rather than cut, with the dot kept at the end of the first part ("2 components ·" / "1 changed"), so a wrapped line never starts with it. Lane headings balance their lines (`text-wrap: balance`). At the zoom floor a long card name may be cut; the card's hover shows it in full.
- A group's label row is its own node (`groupHead`, `web/diagram/flowNodes.ts`) drawn over the links, in the band above the group's cards (`GROUP_HEADER`, 36 units, so a label at the largest text scale clears the group's border), with the label on a `--surface` chip; its hover shows the full name.
- A link label is drawn along its link (`PlacedEdge`, `web/diagram/PlacedEdge.tsx`) at the first spot clear of boxes, group titles and borders, lane separators and the other labels, and if it can, off other links; with no such spot it shows only when its box is focused.
- An open group's label has a `.diagram-group-collapse` icon button (bordered, accent on hover) that shows the group as one box.
- A draft's file on no box shows a `.diagram-note` with an Add it to the map button.
- A map too wide to frame at a legible zoom shows `.diagram-more` on each side it runs past: an opaque gutter (`--more-gutter`) the map is cut off at, with a button that pans that way; the zoom controls move out of its way
- Edges with class `secondary` are dashed
- React Flow's `base.css` is imported by `web/diagram/DiagramCanvas.tsx` and themed through its `--xy-*` variables in `web/diagram/diagram.css`.

## Browser checks

jsdom has no layout, so anything measured in pixels, or in a state that is hard to reach in the app,
is checked in headless Chromium: `npm run smoke` (a CI job too). Each check saves screenshots.

- A check is a page, `web/smoke/<name>.html` + `.tsx`, that mounts the real component, and a
  `scripts/smoke/<name>.mjs` that drives it. `openSmokePage` (`scripts/smoke/browser.mjs`) builds,
  serves and opens the page; its `api` argument answers the page's API calls.
- Copy the post review check (`scripts/smoke/postReview.mjs`) for a new screen, and add it to
  `npm run smoke` and the `smoke` job in `.github/workflows/quality.yml`.
- Break the CSS and see the check fail before trusting it.
- The layout check takes over five minutes in one go. `SMOKE_ONLY=<text>` runs only the cases with
  that text in their name, plus any that share a page with one of them (a `resize` case carries on
  from the page before it). `SMOKE_PART=2/6` runs the second of six parts: start all six at once
  and the whole check takes about a minute on a 16-core machine.
- The checks render only with the DejaVu fonts from `dejavu-fonts-ttf`, the ones CI's runner
  falls back to (with Ubuntu's slight hinting), through a fontconfig file the launcher writes, so a
  case can't pass locally and fail in CI. Linux only (fontconfig). A run where any other font
  renders fails every case and names the font.
