import { type CSSProperties, type JSX, type Ref, useState } from 'react';

import type { Draft } from '../api';
import { type DraftsApi, isDecided, where } from '../sessionState/draftQueue';
import { useExpandedBody } from '../sessionState/expandedBody';
import { type Expanded, toggled, useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { DraftControls } from './DraftControls';
import { Chevron, Location, OpenInCodeView, ReviewCardHead, splitTitle } from './ReviewCard';

// One draft: severity (or "yours"), title, where it goes, body, fix and actions. Used by the
// queue and the full-screen code view's margin. Clicking the card (not one of its controls)
// selects it; `collapsed` leaves out the body and actions (the margin's non-current cards).
// `inCodeView`: already in the code view, so the card doesn't offer to open it again.
export function DraftCard({
  draft: d,
  drafts,
  current = false,
  collapsed = false,
  inCodeView = false,
  onSelect,
  cardRef,
  style,
}: {
  draft: Draft;
  drafts: DraftsApi;
  current?: boolean;
  collapsed?: boolean;
  inCodeView?: boolean;
  onSelect: (d: Draft) => void;
  cardRef?: Ref<HTMLLIElement> | undefined;
  style?: CSSProperties | undefined;
}): JSX.Element {
  const title = splitTitle(d.body).title;
  const words = useSessionWords();
  // A decided suggestion is one line (#41) until its row is clicked open.
  const [open, setOpen] = useState(false);
  const rolled = isDecided(d) && !open;
  const chevron = isDecided(d) ? (
    <Chevron open={open} onToggle={() => setOpen(!open)} label={title ?? where(d.file, d)} />
  ) : undefined;
  const badge = <DraftBadge draft={d} />;
  const sev = d.severity ? ` sev-${d.severity}` : '';
  const excerpt = d.body.trim().split('\n', 1)[0] ?? '';
  return (
    <li
      ref={cardRef}
      style={style}
      data-draft-id={d.id}
      tabIndex={-1}
      aria-current={current || undefined}
      className={`review-card draft-${d.state}${sev}${current ? ' current' : ''} selectable${rolled ? ' rolled' : ''}`}
      onClick={(e) => {
        // Buttons (the file:line chip selects by itself), links, edit boxes and the code or the
        // diagram under an expanded draft do their own thing.
        if (
          e.target instanceof Element &&
          e.target.closest('a, textarea, input, button, .draft-expanded, .draft-diagram')
        ) {
          return;
        }
        if (rolled) setOpen(true);
        onSelect(d);
      }}
    >
      {rolled ? (
        <>
          <ReviewCardHead badge={badge} title={title ?? excerpt} state={d.state} after={chevron} />
          <Location file={d.file} range={d} draftRef={{ draftId: d.id }} />
        </>
      ) : (
        <>
          <ReviewCardHead badge={badge} title={title} state={d.state} after={chevron} />
          <DraftMeta draft={d} inCodeView={inCodeView} />
          {d.stale && d.state !== 'posted' && (
            <p role="status">
              Lines changed in {words.newWork}, so this draft won’t be {words.published}. Comment on
              the new lines instead.
            </p>
          )}
          {collapsed ? (
            (title ?? '') === '' && <p className="review-card-excerpt">{excerpt}</p>
          ) : (
            <DraftControls draft={d} drafts={drafts} />
          )}
          {!collapsed && !inCodeView && <DraftExpansion draft={d} />}
        </>
      )}
    </li>
  );
}

// The draft's severity, or "yours" for one the user wrote.
export function DraftBadge({ draft: d }: { draft: Draft }): JSX.Element {
  return d.severity ? (
    <span className={`badge badge-solid sev-${d.severity}`}>{d.severity}</span>
  ) : (
    <span className="badge origin-you">yours</span>
  );
}

// Where the draft goes (and the way into the code view there), who wrote it, and whether it is
// on the diff.
function DraftMeta({ draft: d, inCodeView }: { draft: Draft; inCodeView: boolean }) {
  return (
    <div className="review-card-meta">
      <Location file={d.file} range={d} draftRef={{ draftId: d.id }} />
      {!inCodeView && <OpenInCodeView file={d.file} line={d.line} draftRef={{ draftId: d.id }} />}
      <span className="muted">{d.origin === 'agent' ? (d.agentName ?? 'agent') : 'you'}</span>
      {d.onDiff ? (
        <span className="badge on-diff" title="Posts as a comment on the changed lines">
          on-diff
        </span>
      ) : (
        <span
          className="badge off-diff"
          title="On lines the PR didn't change, so it goes in the review summary"
        >
          off-diff
        </span>
      )}
    </div>
  );
}

// Code | Diagram under a draft in the list (#80, #81): each shows that body under the draft, and
// pressed again hides it. Only one draft is expanded at a time.
function DraftExpansion({ draft: d }: { draft: Draft }): JSX.Element {
  const { expanded, expand, select, openInCodeView } = useReviewFocus();
  const body = useExpandedBody();
  const show = expanded?.draftId === d.id ? expanded.show : null;
  const toggle = (to: Expanded['show']) => {
    select({ draftId: d.id });
    expand(toggled(expanded, { draftId: d.id, show: to }));
  };
  return (
    <>
      <div className="draft-expansion-row">
        <div role="group" aria-label="Show under the draft" className="segmented draft-expansion">
          <button type="button" aria-pressed={show === 'code'} onClick={() => toggle('code')}>
            Code
          </button>
          <button
            type="button"
            aria-pressed={show === 'diagram'}
            onClick={() => toggle('diagram')}
            title="The map's boxes for this file and the boxes linked to them"
          >
            Diagram
          </button>
        </div>
        {show === 'code' && (
          <button
            type="button"
            className="btn-subtle draft-open-full"
            onClick={() => openInCodeView(d.file, d.line, { draftId: d.id })}
          >
            Open full file
          </button>
        )}
      </div>
      {show !== null && body(d, show)}
    </>
  );
}
