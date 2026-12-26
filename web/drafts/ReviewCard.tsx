import { type JSX, type ReactNode, useState } from 'react';

import { type ReadFix, readFix } from '../../shared/fix';
import type { Draft, LineRange } from '../api';
import { type DraftRef, where } from '../sessionState/draftQueue';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { Icon } from '../ui/Icon';
import { languageOf, Markdown } from '../ui/Markdown';

// The parts of a review card, shared by the drafts (DraftCard.tsx) and agent detail's findings.

// Agent drafts start with a `**title**` line: that line becomes the card's heading.
export function splitTitle(body: string): { title: string | null; rest: string } {
  const m = /^\*\*([^*\n]+)\*\*[ \t]*(?:\n+|$)/.exec(body);
  const title = m?.[1];
  return m && title !== undefined
    ? { title: title.trim(), rest: body.slice(m[0].length) }
    : { title: null, rest: body };
}

export const joinTitle = (title: string, rest: string): string =>
  title.trim() === '' ? rest : `**${title.trim()}**\n\n${rest}`;

// Opens and closes a decided draft's card (#41).
export function Chevron({
  open,
  onToggle,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className="btn-subtle icon-button chevron"
      aria-expanded={open}
      aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
      onClick={onToggle}
    >
      <Icon size={14} strokeWidth={1.5}>
        <path d={open ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} />
      </Icon>
    </button>
  );
}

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
  const words = useSessionWords();
  return (
    <div className="review-card-head">
      {badge}
      {title !== null && title !== '' && (
        <Heading className="review-card-title">
          <Markdown inline>{title}</Markdown>
        </Heading>
      )}
      {state && (
        <span
          className={`badge draft-state${state === 'accepted' ? ' status-pass' : ''}`}
          title={stateTitle(state, words, stale)}
        >
          {state}
        </span>
      )}
      {after}
    </div>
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
    <button
      className="location"
      aria-label={`Go to ${label}`}
      aria-expanded={open}
      disabled={!can}
      title={title}
      onClick={(e) => {
        if (open) {
          e.stopPropagation(); // the card would select (and so reopen) it
          jump.close();
          return;
        }
        jump.jumpTo(file, range.line, draftRef);
      }}
    >
      {label}
    </button>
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
  const long = text.length > 600 || text.split('\n').length > 12;
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="review-body">
      <Markdown className={long && !open ? 'clamped' : undefined} jump={jump}>
        {text}
      </Markdown>
      {long && (
        <button
          className="btn-subtle show-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

export function SuggestedFix({ fix, file }: { fix: string; file: string }): JSX.Element | null {
  const markdown = fixMarkdown(readFix(fix));
  if (markdown === null) return null;
  return (
    <figure className="suggested-fix" aria-label="Suggested fix">
      <figcaption>Suggested fix</figcaption>
      <Markdown language={languageOf(file)}>{markdown}</Markdown>
    </figure>
  );
}

function fixMarkdown(read: ReadFix): string | null {
  switch (read.kind) {
    case 'none': {
      return null;
    }
    case 'text': {
      return read.text;
    }
    case 'code': {
      const longest = Math.max(2, ...(read.code.match(/`+/g) ?? []).map((run) => run.length));
      const fence = '`'.repeat(longest + 1);
      return `${fence}\n${read.code}\n${fence}`;
    }
  }
}
