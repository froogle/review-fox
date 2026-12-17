# Styling

Dark, dense, node-editor look (deep navy dot-grid canvas, rounded cards with an icon tile, luminous aqua accent). Styles are global: element defaults in `web/styles/base.css`, classes any screen uses in `web/styles/components.css`, and one sheet per feature in its folder (`web/diagram/diagram.css`, `web/drafts/drafts.css`, …). `web/styles/index.css` imports them all in cascade order; add a new sheet there, and don't reorder the lines without checking what overlaps. `web/main.tsx` imports it once, then the colour themes (`web/styles/themes.css`). Only the Monaco sheets (`web/code/diffTheme.css`, `draftLines.css`) load with the editor instead. No CSS modules or CSS-in-JS. Use the tokens and classes below; don't add new colours or sizes in components.

## Elements and rows

- **Element defaults** do most of the work: body, headings, links, `button` (default), `button[type=submit]` (primary), inputs, `code`/`pre`, tables, scrollbars, `:focus-visible` ring. `role="status"` renders as an amber notice and `role="alert"` as a red one.
- **Row lists** (`ul.rows` of `<li><button>`) render as a bordered block of dense clickable rows; `aria-current` marks the selected row. Add `card-grid` (+ `repos` / `prs` / `sessions` for the icon) for a card grid instead; `file-rows` makes rows monospace. Styling never keys on `aria-label`, which is only for accessibility (and tests).

## Themes and font scale

- 12 colour themes (#27), each a `[data-theme="<id>"]` block in `web/styles/themes.css` defining every colour token below as `#rrggbb` (Navy's block is also the `:root` fallback)
- `data-theme` sits on `<html>`; an element with its own `data-theme` (the settings swatches) renders in that theme
- A new colour token goes in **every** block.
- `--shadow` is the box-shadow colour (black on dark themes, a slate on light ones), used as `color-mix(in srgb, var(--shadow) N%, transparent)`; no stylesheet hard-codes a colour or falls back on a defined token (checked in `web/styles/themes.test.tsx`).
- `npm test` checks WCAG AA contrast for text, status, severity, diff and code tokens on their surfaces (`web/styles/contrast.ts`), including the code colours and draft outlines on the diff editor's inserted-line wash and the changed-characters wash stacked on it, blended at the alphas in `web/code/diffWash.ts` (the single source of the wash alphas, as Monaco paints them). The contrast check lives in that test (`web/styles/themes.test.tsx`).
- Size tokens stay in `web/styles/base.css` `:root`.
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
- `--font-sans --font-mono`
- `--fs-xs --fs-sm --fs --fs-md --fs-lg --fs-read`, `--lh-read`, `--font-scale`
- `--gear-reserve` (the space kept free at the right of the update banner and plain pages for the settings gear)

## Colour classes

- **Colour classes** `status-working|pass|blocker|error`, `sev-blocker|major|minor|nit`, `on-diff`, `off-diff` set `--c`, which `.badge`, `.dot`, `.card` and `.accent-left` pick up. E.g. `<span class="badge sev-major">major</span>`.

## Card

- Agent cards, diagram nodes: `<div class="card status-working"><span class="card-icon">S</span><span class="card-body"><span class="card-label">Security</span><span class="card-sub">12k tokens</span></span></div>`.
- `.card-sub.card-warning` (amber) for a note on a finished run, such as a failed duplicate check
- `aria-current` for the selected one. Works on `<button>`.

## Layout and utility classes

- `.canvas` (dot-grid area, e.g. the diagram)
- `.panel` (bordered box)
- `.modal` (with `.panel`, on a native modal `<dialog>`: its frame and `::backdrop`; the post review and Updating dialogs)
- `.drawer` (a full-height side drawer over the main area, next to the rail; width, padding and z-index come from its own class, `.agent-drawer` or `.prompt-dialog`)
- `.row`, `.stack` (on a `form` too: one full-width column)
- `.grow`, `.truncate`
- `.mono` (code, SHAs, paths)
- `.muted`, `.faint`
- `.btn-primary`, `.btn-subtle`
- `.segmented` (a switch: a group of `aria-pressed` buttons, `web/posting/posting.css`): Write / Preview, Comments | Diagram, a draft's Code | Diagram
- Outline icons: `<Icon size strokeWidth>` (`web/ui/Icon.tsx`) with the shapes, on a 16x16 grid, as its children. It takes the text's colour and is hidden from screen readers, so the button around it needs the label. The settings gear is a filled icon and doesn't use it.

## Repo screen (`web/home/RepoStart.tsx`)

- A `.btn-subtle` "All repos" button back to home at the top, then `.repo-head` (name and path left, the "Review my changes" button right; it shows the local review's form in a `.repo-panel`)
- The search is a `.pr-search` strip (raised, bordered): the search box, Search and a `.btn-subtle` Clear search at the end while results show.
- Each PR list (and the search results) is a `.repo-panel` with its heading, a `.pr-count` "Showing 100 of N" when capped, and the PR cards; a PR with an open session has a `.badge.status-pass.pr-session`.

## Loading, empty and error states

- `<Spinner />` (`web/ui/Spinner.tsx`). Inherits text colour.
- Step progress: `<ol class="steps">` with `<li class="step-done|step-active|step-pending|step-failed">`; put `<Spinner />` first inside the active step.
- A button that runs something: `useAction(fn)` (`web/ui/useAction.ts`) gives `{ pending, error, run }`. `run` never rejects, so show `error`.
- Skeleton rows while a list loads: `<Skeleton label rows />` (`web/ui/Skeleton.tsx`).
- `.empty-state` (a `<strong>` headline, then what to do next)
- `<ErrorState title error onRetry? />` (`web/ui/ErrorState.tsx`): the announced `.error-state` box with what failed, the error and Retry. A box with other content writes the class itself, with `role="alert"`.
- With `prefers-reduced-motion`, all animation stops (spinner shows as a static arc), so always pair a spinner with text. Animation driven from code asks `prefersReducedMotion()` (`web/ui/prefersReducedMotion.ts`).

## Markdown

- Render agent output and GitHub comments with `<Markdown>` (`web/ui/Markdown.tsx`; `inline` for titles, `language` for fences without one).
- It treats content as untrusted: no raw HTML, no images, only http(s)/relative links.
- Code is highlighted with highlight.js classes coloured from the tokens.
- Body text uses `--fs-read`/`--lh-read`; inline code `--code-text`/`--code-bg`; bare file references and `path:line` (a jump link with `jump`) `--code-symbol`.
- A file link (`.ref-link`) is an `<a role="button">`: a `<button>` can't wrap with the text around it.

## Review cards

- Drafts in the queue, findings in agent detail; a draft is `web/drafts/DraftCard.tsx`, a follow-up `FollowUpCard.tsx`, the shared parts in `web/drafts/ReviewCard.tsx`, a draft's actions in `web/drafts/DraftControls.tsx`.
- `.review-card.sev-*` with `ReviewCardHead` (severity badge, title, state), `.review-card-meta` (`Location` file:line chip that jumps to code), `ReviewBody` (Markdown, "Show more" when long) and `SuggestedFix`
- The severity edge is the card's left border; the current draft is an outline ring outside it.
- Decided suggestions (accepted/discarded) roll up to `.review-card.rolled` (badge, title, state, chevron, small file:line) until clicked open (Edit / Undo)
- The queue (`web/drafts/DraftQueue.tsx`, its folded groups `Fold.tsx`) lists undecided suggestions, then yours, then a folded `.decided-drafts` "Decided (N)" group, then "Posted (N)" and "N suppressed" groups of the same kind (each suppressed draft beside what it repeats, with Restore)
- Follow-ups (#23) are listed apart under "Follow-ups (N)": a `.badge.origin-follow-up` badge, the GitHub thread inline as a `.follow-up-thread` list of `.review-thread-comment`s (the answered reply marked), a link to the thread, and the usual actions.
- A decision makes the next undecided suggestion current (focused; in the code view, the code follows); with focus in the drafts list `a` / `d` accept / discard and `j` / `k` move.
- Clicking a card selects it. In the list, a file:line chip or `path:line` link opens the full-screen code view there (#78).
- A file:line chip or `path:line` link clicked again while the code shows that line closes the code (`aria-expanded`): in the code view's margin, or beside the map.

## Monaco

- Inline diff (`web/code/DiffEditor.tsx`) with the `review-fox` theme (`web/code/diffTheme.ts`, built from the current theme's tokens, `vs` base for light themes and `vs-dark` for dark; call `defineDiffTheme()` before mounting any Monaco editor, pass `theme={DIFF_THEME}` and `fontSize: monacoFontSize()`).
- The theme is redefined, and every editor's font resized, whenever `<html>`'s `data-theme` or `--font-scale` changes.
- Inserted code tinted `--added`, removed lines faint grey (`web/code/diffTheme.css`).
- Every editor gets `language={languageFor(path)}` (`web/code/monacoLanguage.ts`, extension/filename map; ERB highlights as HTML); add a language there, not per editor.
- Workers come from `?worker` imports in `MonacoEnvironment.getWorker` (`DiffEditor.tsx`); Monaco's default worker URLs don't survive the production build.
- After touching Monaco setup run `npm run smoke:monaco`.

## Session shell

- `.session` grid (`.session-header`, then `.session-body`: `.session-rail` and `.session-center`)
- `.session-center` holds `.session-views` (the Comments | Diagram switch, a `.segmented` group, hidden in the code view) over `.session-main`
- `.session-main.view-comments` shows `.session-drafts` (the drafts list, `.session-drafts-body` in a column of reading width, with `.session-drafts-footer` for posting); `.session-main.view-diagram` shows the map, split with `.code-pane` when a box is open (`.split`). The list stays mounted (`hidden`) under the map and the code view; the map, once shown, stays mounted under the list.
- `.agent-drawer`
- `.post-dialog` (the post-review modal `<dialog>`; `.post-actions` pins the posting status, error and buttons to its bottom edge)
- `.prompt-dialog` (an agent's prompt: `.prompt-fixed` read-only text around the `.prompt-editable` textarea)
- `.code-pane` (+ `.code-pane-resize`, `.code-tab`)
- `.rail-open` on `.session` picks the columns; a closed rail shows a `.panel-tab`
- `.update-banner` is the update notice across the top of every screen (`web/update/UpdateBanner.tsx`)
- `.update-overlay` is the Updating modal `<dialog>` shown while an update applies
- `.credit` is the centred "© 2026, Peter Wright · GitHub" line at the foot of the rail (and of the home screen, `main.home`), drawn by `<Credit />` (`web/ui/Credit.tsx`)
- Resize handles are `.resize-handle` (+ `.rail-resize`, `.code-pane-resize` for placement).
- `--rail-w` is the chosen width (set inline once resized); anything placed by the rail's width uses `--rail-fit`, the same width capped to the window. `--margin-w` is the code view's draft margin.
- Code view: `.session-main.full`, `.code-editor-row` (editor + `.draft-margin`, with `.draft-margin-elsewhere` above for drafts off the shown lines).
- `.review-card.current` marks the current draft; on narrow cards the badges sit above the title
- `.draft-expansion` is a draft's Code | Diagram switch (a `.segmented` group). `.draft-expanded` is what an expanded draft shows inside its card (clicks in it don't select the card); `.draft-code` is its code (#80), with `.draft-code-bar` (Open full file) over the editor, `--code-rows` lines tall; `.draft-diagram` is its diagram (#81), a fixed height so the list scrolls past

## Supported width

The session view works from **1024px** wide with the rail open, at up to 150% text (#5): the drafts list (with a draft expanded to show its code, #80), the map with a box's code beside it, and the full-screen code view (#78). All of it is CSS, with no resize code.

- The main area keeps 480px and the rail at least 200 (the minimums in `web/session/sessionPanels.tsx`). The saved rail width is left alone, so it comes back in a wide window. Under 680px the area below the session header scrolls sideways.
- A main area under 600px (a rail saved wide) can't hold the map (240) and the code (360): the code covers the map, which stays mounted and reframes itself when shown again (`@container session-main`).
- The code bar follows the pane's own width (`@container code-pane`), in `em` so larger text switches sooner: under `43em` (560px at 100% text) the file tabs get their own row and the words "GitHub comments" go; in the code view that happens under `85em`, and under `56em` the changed-file picker gets a row too.
- After touching the session shell, the code bar or the review cards run `npm run smoke:layout`, and look at its screenshots.

## Diagram

- `<section class="canvas diagram">`
- Nodes are `button.card.diagram-node` (`.changed` = accent ring + glow, `aria-current` = open in the split) with a `.diagram-expand` (+) button and a `.diagram-chat` (💬) button (`.has-chat` keeps it shown with a `.dot.diagram-chat-dot` in `--accent` when the node has a chat thread)
- `.diagram-toast` floats expansion progress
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
