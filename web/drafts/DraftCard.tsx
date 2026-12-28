import { type CSSProperties, type JSX, type Ref, useState } from 'react';

import type { Draft } from '../api';
import { type DraftsApi, isDecided, where } from '../sessionState/draftQueue';
import { useExpandedBody } from '../sessionState/expandedBody';
import { type Expanded, toggled, useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { Markdown } from '../ui/Markdown';
import { Chevron, splitTitle } from './commentParts';
import { DraftControls } from './DraftControls';
import { Location, ReviewCardHead } from './ReviewCard';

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
  const stale = d.stale && d.state !== 'posted';
  const after = (
    <>
      {d.yours && d.origin === 'agent' && d.state !== 'posted' && (
        <span className="badge" title="You changed this suggestion's text">
          edited
        </span>
      )}
      {isDecided(d) && (
        <Chevron open={open} onToggle={() => setOpen(!open)} label={title ?? where(d.file, d)} />
      )}
    </>
  );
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
          <ReviewCardHead
            badge={badge}
            title={title ?? excerpt}
            state={d.state}
            after={after}
            stale={stale}
          />
          <Location file={d.file} range={d} draftRef={{ draftId: d.id }} />
        </>
      ) : (
        <>
          <ReviewCardHead badge={badge} title={title} state={d.state} after={after} stale={stale} />
          <DraftMeta draft={d} />
          {stale && (
            <p role="status">
              Lines changed in {words.newWork}, so this draft won’t be {words.published}. Comment on
              the new lines instead.
            </p>
          )}
          {collapsed ? (
            (title ?? '') === '' && (
              <p className="review-card-excerpt">
                <Markdown inline>{excerpt}</Markdown>
              </p>
            )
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
    <span className="badge origin-you" title="You wrote this draft">
      yours
    </span>
  );
}

function DraftMeta({ draft: d }: { draft: Draft }) {
  return (
    <div className="review-card-meta">
      <Location file={d.file} range={d} draftRef={{ draftId: d.id }} />
      <span className="muted">{d.origin === 'agent' ? (d.agentName ?? 'agent') : 'you'}</span>
      {d.onDiff ? (
        <span className="badge on-diff" title="Posts as a comment on the changed lines">
          on-diff
        </span>
      ) : (
        <span
          className="badge off-diff"
          title="On lines the PR didn't change, so it is posted under the review summary"
        >
          off-diff
        </span>
      )}
    </div>
  );
}

function DraftExpansion({ draft: d }: { draft: Draft }): JSX.Element {
  const { expanded, expand, select, openInCodeView } = useReviewFocus();
  const body = useExpandedBody();
  const show = expanded?.draftId === d.id ? expanded.show : null;
  const toggle = (to: Expanded['show']) => {
    if (to !== 'chat') select({ draftId: d.id });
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
          <button type="button" aria-pressed={show === 'chat'} onClick={() => toggle('chat')}>
            Chat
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
