import { type CSSProperties, type JSX, type ReactNode, type Ref, useState } from 'react';

import type { Draft } from '../api';
import { type DraftsApi, isDecided, where } from '../sessionState/draftQueue';
import { useSessionWords } from '../sessionState/sessionWords';
import { DraftControls } from './DraftControls';
import { Chevron, Location, OpenInCodeView, ReviewCardHead, splitTitle } from './ReviewCard';

// One draft: severity (or "yours"), title, where it goes, body, fix and actions. Used by the
// queue and the full-screen code view's margin. Clicking the card (not one of its controls)
// selects it; `collapsed` leaves out the body and actions (the margin's non-current cards).
// `inCodeView`: already in the code view, so the card doesn't offer to open it again.
// `below`: what an expanded draft shows under it (#80); clicks in it don't select the card.
export function DraftCard({
  draft: d,
  drafts,
  current = false,
  collapsed = false,
  inCodeView = false,
  onSelect,
  cardRef,
  style,
  below,
}: {
  draft: Draft;
  drafts: DraftsApi;
  current?: boolean;
  collapsed?: boolean;
  inCodeView?: boolean;
  onSelect: (d: Draft) => void;
  cardRef?: Ref<HTMLLIElement> | undefined;
  style?: CSSProperties | undefined;
  below?: ReactNode;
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
        // Buttons (the file:line chip selects by itself), links, edit boxes and the code under an
        // expanded draft do their own thing.
        if (
          e.target instanceof Element &&
          e.target.closest('a, textarea, input, button, .draft-expanded')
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
        </>
      )}
      {below}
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
      <span className={`badge ${d.onDiff ? 'on-diff' : 'off-diff'}`}>
        {d.onDiff ? 'on-diff' : 'off-diff'}
      </span>
    </div>
  );
}
