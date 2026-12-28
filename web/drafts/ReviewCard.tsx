import type { JSX, ReactNode } from 'react';

import type { Draft, LineRange } from '../api';
import { type DraftRef, where } from '../sessionState/draftQueue';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { Icon } from '../ui/Icon';
import { CardHead, CommentBody, LocationChip } from './commentParts';

// The parts of a review card, shared by the drafts (DraftCard.tsx) and agent detail's findings.

function stateTitle(
  state: Draft['state'],
  words: ReturnType<typeof useSessionWords>,
  stale: boolean,
): string {
  const titles: Record<Draft['state'], string> = {
    suggested: 'Not decided yet: accept it or discard it',
    accepted: stale
      ? `Left out: its lines changed in ${words.newWork}, so it won’t be ${words.published}`
      : `Goes in the review when you ${words.publish} it`,
    discarded: 'Left out of the review',
    suppressed: 'Held back as a repeat of a prior issue',
    posted: `Already ${words.published} in a review`,
  };
  return titles[state];
}

// Header row shared by draft and finding cards.
export function ReviewCardHead({
  badge,
  title,
  state,
  Heading = 'h3',
  after,
  stale = false,
}: {
  badge?: ReactNode;
  title: string | null;
  state?: Draft['state'] | undefined;
  Heading?: 'h3' | 'h5';
  after?: ReactNode; // e.g. the collapse chevron of a decided draft
  stale?: boolean;
}): JSX.Element {
  return (
    <CardHead
      badge={badge}
      title={title}
      Heading={Heading}
      after={after}
      pill={state && <StatePill state={state} stale={stale} />}
    />
  );
}

export function StatePill({
  state,
  stale,
}: {
  state: Draft['state'];
  stale: boolean;
}): JSX.Element {
  const words = useSessionWords();
  return (
    <span
      className={`badge draft-state${state === 'accepted' ? ' status-pass' : ''}`}
      title={stateTitle(state, words, stale)}
    >
      {state}
    </span>
  );
}

// The file:line chip; opens the code there, or closes it when it's already showing that line
// for this draft (#41).
export function Location({
  file,
  range,
  draftRef,
}: {
  file: string;
  range: LineRange;
  draftRef?: DraftRef;
}): JSX.Element {
  const label = where(file, range);
  const words = useSessionWords();
  const jump = useReviewFocus();
  const can = jump.canJump(file);
  const open = jump.isShowing(file, range.line, draftRef);
  let title = `Not one of ${words.changedFiles}`;
  if (can) title = open ? 'Close code' : 'Open in code view';
  return (
    <LocationChip
      label={label}
      title={title}
      open={open}
      disabled={!can}
      onOpen={() => jump.jumpTo(file, range.line, draftRef)}
      onClose={jump.close}
    />
  );
}

// Icon button beside the file:line chip: opens the full-screen code view at the line, with the
// draft selected in its margin.
export function OpenInCodeView({
  file,
  line,
  draftRef,
}: {
  file: string;
  line: number;
  draftRef: DraftRef;
}): JSX.Element {
  const jump = useReviewFocus();
  return (
    <button
      type="button"
      className="btn-subtle icon-button"
      aria-label="Open in code view"
      title="Open in code view"
      onClick={() => jump.openInCodeView(file, line, draftRef)}
    >
      <Icon size={14} strokeWidth={1.5}>
        <path d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10" />
        <path d="M6.5 6.5 5 8l1.5 1.5M9.5 6.5 11 8l-1.5 1.5" />
      </Icon>
    </button>
  );
}

export function ReviewBody({ text, from }: { text: string; from?: number | undefined }): ReactNode {
  const focus = useReviewFocus();
  const jump =
    from === undefined
      ? focus
      : {
          ...focus,
          jumpTo: (file: string, line: number) => focus.jumpTo(file, line, undefined, from),
        };
  return <CommentBody text={text} jump={jump} />;
}
