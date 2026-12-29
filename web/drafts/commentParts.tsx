import { type JSX, type ReactNode, useState } from 'react';

import { type ReadFix, readFix } from '../../shared/fix';
import { Icon } from '../ui/Icon';
import { languageOf, Markdown, type MarkdownJump } from '../ui/Markdown';

export function splitTitle(body: string): { title: string | null; rest: string } {
  const m = /^\*\*([^*\n]+)\*\*[ \t]*(?:\n+|$)/.exec(body);
  const title = m?.[1];
  return m && title !== undefined
    ? { title: title.trim(), rest: body.slice(m[0].length) }
    : { title: null, rest: body };
}

export const joinTitle = (title: string, rest: string): string =>
  title.trim() === '' ? rest : `**${title.trim()}**\n\n${rest}`;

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

export function CardHead({
  badge,
  title,
  Heading = 'h3',
  pill,
  after,
  absoluteLinksOnly = false,
}: {
  badge?: ReactNode;
  title: string | null;
  Heading?: 'h3' | 'h5';
  pill?: ReactNode;
  after?: ReactNode;
  absoluteLinksOnly?: boolean;
}): JSX.Element {
  return (
    <div className="review-card-head">
      {badge}
      {title !== null && title !== '' && (
        <Heading className="review-card-title">
          <Markdown inline absoluteLinksOnly={absoluteLinksOnly}>
            {title}
          </Markdown>
        </Heading>
      )}
      {pill}
      {after}
    </div>
  );
}

export function LocationChip({
  label,
  title,
  open,
  disabled,
  onOpen,
  onClose,
}: {
  label: string;
  title: string;
  open: boolean;
  disabled: boolean;
  onOpen: () => void;
  onClose: () => void;
}): JSX.Element {
  return (
    <button
      className="location"
      aria-label={`Go to ${label}`}
      aria-expanded={open}
      disabled={disabled}
      title={title}
      onClick={(e) => {
        if (open) {
          e.stopPropagation();
          onClose();
          return;
        }
        onOpen();
      }}
    >
      {label}
    </button>
  );
}

export function CommentBody({
  text,
  jump,
  absoluteLinksOnly = false,
}: {
  text: string;
  jump?: MarkdownJump;
  absoluteLinksOnly?: boolean;
}): ReactNode {
  const long = text.length > 600 || text.split('\n').length > 12;
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="review-body">
      <Markdown
        className={long && !open ? 'clamped' : undefined}
        jump={jump}
        absoluteLinksOnly={absoluteLinksOnly}
      >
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

export function SuggestedFix({
  fix,
  file,
  absoluteLinksOnly = false,
}: {
  fix: string;
  file: string;
  absoluteLinksOnly?: boolean;
}): JSX.Element | null {
  const markdown = fixMarkdown(readFix(fix));
  if (markdown === null) return null;
  return (
    <figure className="suggested-fix" aria-label="Suggested fix">
      <figcaption>Suggested fix</figcaption>
      <Markdown language={languageOf(file)} absoluteLinksOnly={absoluteLinksOnly}>
        {markdown}
      </Markdown>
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
