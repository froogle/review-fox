import { createContext, useContext, useEffect, useMemo, useState } from 'react';

import type { ChangedFile, Draft, LineRange } from '../api';
import type { MarkdownJump } from '../ui/Markdown';
import { type DraftRef, type DraftsApi, queueOrder } from './draftQueue';

// One file in the split: a changed file shows as a diff, any other file read-only (spec §8).
export interface CodeTab {
  path: string;
  diff?: ChangedFile;
}

// What the split's code side shows: a diagram node's files, or one file from the list / a jump.
export interface CodeView {
  title: string;
  tabs: CodeTab[];
  active: string; // path of the shown file tab
  // A node opened from its 💬 also has a Chat tab (#42): 'selected' shows it instead of `active`.
  chat?: 'open' | 'selected';
}

// A new object on every jump, so jumping to the same line again re-reveals.
export interface Reveal {
  file: string;
  line: number;
  from?: number;
}

// What the code side shows (null: closed), and the diagram node it was opened from.
export type CodeTarget = CodeView & { nodeId: string | null };

// Plain shapes of Monaco's selection and scroll, so review focus stays testable without it.
export interface TextSelection {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}
// The top visible line and the pixels scrolled past its top: unlike a raw scrollTop, the inline
// diff's removed-line zones (added after the diff is computed) don't skew it.
export interface ScrollSpot {
  line: number;
  offset: number;
}
// Where an explanation was open when a reference in it was followed (#68).
export interface ExplainFrom {
  path: string;
  range: LineRange;
  selection: TextSelection;
  scroll: ScrollSpot;
}
// The Back bar's origin: that, and the code view to return to.
export type ExplainOrigin = ExplainFrom & { code: CodeTarget };

// The one draft expanded in the drafts list (#80, #81), and whether it shows its code or the
// part of the map around its file.
export interface Expanded {
  draftId: number;
  show: 'code' | 'diagram';
}

// What `to` pressed leaves expanded: `to`, or nothing when it is already what shows.
export const toggled = (expanded: Expanded | null, to: Expanded): Expanded | null =>
  expanded?.draftId === to.draftId && expanded.show === to.show ? null : to;

// The review focus (spec §9): the current draft, and where the code is showing. Chosen from the
// diagram, the drafts list or the code, and shown in all three.
export interface ReviewFocus {
  current: number | null; // the current draft's id
  code: CodeTarget | null;
  reveal: Reveal | null; // the line the code was last taken to
  full: boolean; // the full-screen code view (spec §8)
  // The map is showing, so code can open beside it (#78). With the drafts list showing instead,
  // code only opens full-screen, and leaving the code view closes it.
  split: boolean;
  expanded: Expanded | null;
  // Expands a draft (it becomes current), or with null closes the one expanded; only one draft
  // is expanded at a time. j / k and deciding move it along (#80).
  expand: (to: Expanded | null) => void;
  // Only files in the PR open as diffs; files outside it open read-only, binary ones not at all.
  canJump: (file: string) => boolean;
  select: (ref: DraftRef) => void; // makes the draft current, leaving the code where it is
  // Shows the line (the draft current); `from`: the draft whose text linked to it.
  jumpTo: (file: string, line: number, ref?: DraftRef, from?: number) => void;
  openInCodeView: (file: string, line: number, ref?: DraftRef) => void; // jumpTo, full-screen
  // Where Back to Explain returns to (#68): set by following a reference from an explanation.
  origin: ExplainOrigin | null;
  // Follows a reference from Explain's answer to the code (#67): records the origin, then jumps.
  follow: (file: string, line: number, from: ExplainFrom) => void;
  // Explain's answer's references (#68): they follow, from where the explanation is at the click.
  explainJump: (from: () => ExplainFrom) => Pick<MarkdownJump, 'canJump' | 'jumpTo'>;
  // Asks the editor of `reopen.path` to restore the selection and scroll and reopen the
  // explanation there; it calls `reopened` once it has.
  reopen: ExplainFrom | null;
  back: () => void; // the Back bar's Back: the origin's code view, then the reopen
  reopened: () => void;
  dismissBack: () => void; // the Back bar's ✕
  explainStarted: () => void; // a new Explain replaces where Back would go
  // The code is open where this link last took it (and, for a draft's link, on that draft):
  // a code link clicked again closes the code (#41).
  isShowing: (file: string, line: number, ref?: DraftRef) => boolean;
  close: () => void;
  // j / k (#41): the next / previous draft in queue order becomes current and gets focus; open code follows.
  next: () => void;
  prev: () => void;
  // Accepting or discarding moves on to the next undecided suggestion in queue order (#41).
  decide: (id: number, state: Draft['state']) => Promise<void>;
  open: (code: CodeTarget | null) => void;
  toggleFull: () => void;
}

export const fileTarget = (f: ChangedFile): CodeTarget => ({
  title: f.path,
  tabs: [{ path: f.path, diff: f }],
  active: f.path,
  nodeId: null,
});

// j / k (#41): the draft `by` places from the current one in `order`, stopping at either end; the
// first when none of them is current.
export function stepIn(order: Draft[], current: number | null, by: number): Draft | null {
  const at = order.findIndex((d) => d.id === current);
  return (at === -1 ? order[0] : order[Math.max(0, Math.min(order.length - 1, at + by))]) ?? null;
}

// Accepting or discarding moves on (#41): to the suggestion after the decided one in `undecided`
// (as it was before deciding), else the first one left.
export async function decideAndMoveOn(
  undecided: Draft[],
  { id, state }: { id: number; state: Draft['state'] },
  setState: DraftsApi['setState'],
  moveTo: (d: Draft | null) => void,
): Promise<void> {
  await setState(id, state);
  const at = undecided.findIndex((d) => d.id === id);
  if (state === 'suggested' || at === -1) return;
  const rest = undecided.filter((d) => d.id !== id);
  moveTo(rest[at] ?? rest[0] ?? null);
}

export function useReviewFocusState(
  { drafts, setState }: Pick<DraftsApi, 'drafts' | 'setState'>,
  files: ChangedFile[] | null,
  split = true,
): ReviewFocus {
  const [code, setCode] = useState<CodeTarget | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const [expanded, setExpanded] = useState<Expanded | null>(null);
  const [origin, setOrigin] = useState<ExplainOrigin | null>(null);
  const [reopen, setReopen] = useState<ExplainFrom | null>(null);
  // A moved-to draft's card gets focus: in the drafts list when it shows, else the code view's
  // margin.
  const [focusReq, setFocusReq] = useState<{ id: number } | null>(null);
  useEffect(() => {
    if (!focusReq) return;
    const sel = `[data-draft-id="${focusReq.id}"]`;
    const card =
      document.querySelector<HTMLElement>(`.session-drafts:not([hidden]) ${sel}`) ??
      document.querySelector<HTMLElement>(`.draft-margin ${sel}`);
    card?.focus({ preventScroll: true }); // the queue scrolls it into view (respecting reduced motion)
  }, [focusReq]);

  return useMemo(() => {
    // A reopen not yet done is for its own file: moving to another one first drops it (#66).
    const leave = (path: string) => setReopen((r) => (r?.path === path ? r : null));
    // In the open node's tabs when the file is one of them, else on its own (as a diff when the
    // PR changed it, read-only when not).
    const show = (path: string, line: number, from?: number) => {
      const f = files?.find((x) => x.path === path);
      if (code?.tabs.some((t) => t.path === path))
        setCode({ ...code, active: path, ...(code.chat && { chat: 'open' }) });
      else if (f) setCode(fileTarget(f));
      else setCode({ title: path, tabs: [{ path }], active: path, nodeId: null });
      setReveal({ file: path, line, ...(from !== undefined && { from }) });
      leave(path);
    };
    const refDraft = (ref?: DraftRef) =>
      ref &&
      drafts.find((x) => ('draftId' in ref ? x.id === ref.draftId : x.findingId === ref.findingId));
    const select = (ref?: DraftRef) => {
      const d = refDraft(ref);
      if (d) setCurrent(d.id);
    };
    const moveTo = (d: Draft | null) => {
      setCurrent(d?.id ?? null);
      setExpanded((e) => e && d && { ...e, draftId: d.id });
      if (!d) return;
      if (code) show(d.file, d.line);
      setFocusReq({ id: d.id }); // a new object every time, so the card gets focus again
    };
    // Decided suggestions are folded away unless one of them is current.
    const step = (by: number) => {
      const { undecided, yours, decided } = queueOrder(drafts);
      const order = [
        ...undecided,
        ...yours,
        ...(decided.some((d) => d.id === current) ? decided : []),
      ];
      moveTo(stepIn(order, current, by));
    };
    const jumpTo = (file: string, line: number, ref?: DraftRef, from?: number) => {
      select(ref);
      show(file, line, from);
      if (!split) setFull(true);
    };
    // Closing the code (✕, Esc, a head reload) forgets the way back.
    const open = (to: CodeTarget | null) => {
      setCode(to);
      if (to) {
        leave(to.active);
        return;
      }
      setOrigin(null);
      setReopen(null);
    };
    const close = () => {
      open(null);
      setFull(false);
    };
    const follow = (file: string, line: number, from: ExplainFrom) => {
      setOrigin(code && { ...from, code });
      jumpTo(file, line);
    };
    const canJump = (path: string) => files?.every((f) => !(f.path === path && f.binary)) ?? false;
    return {
      current,
      code,
      reveal,
      full,
      split,
      expanded,
      expand(to) {
        setExpanded(to);
        if (to) setCurrent(to.draftId);
      },
      canJump,
      select,
      jumpTo,
      origin,
      reopen,
      back() {
        if (!origin) return;
        const { code: to, ...from } = origin;
        setCode(to);
        setReopen(from); // a new object every time, so the editor reopens even at the same place
        setOrigin(null);
      },
      reopened: () => setReopen(null),
      dismissBack: () => setOrigin(null),
      explainStarted: () => setOrigin(null),
      follow,
      explainJump: (from) => ({ canJump, jumpTo: (file, line) => follow(file, line, from()) }),
      openInCodeView(file, line, ref) {
        jumpTo(file, line, ref);
        setFull(true);
      },
      isShowing: (path, line, ref) =>
        code?.chat !== 'selected' &&
        code?.active === path &&
        reveal?.file === path &&
        reveal.line === line &&
        (!ref || (refDraft(ref)?.id ?? null) === current),
      close,
      next: () => step(1),
      prev: () => step(-1),
      decide: (id, state) =>
        decideAndMoveOn(queueOrder(drafts).undecided, { id, state }, setState, moveTo),
      open,
      toggleFull() {
        if (full) {
          if (split) setFull(false);
          else close();
          return;
        }
        if (!code) {
          const { undecided, yours, decided } = queueOrder(drafts);
          const d = drafts.find((x) => x.id === current) ?? [...undecided, ...yours, ...decided][0];
          if (d) {
            setCurrent(d.id);
            show(d.file, d.line);
          } else if (files?.[0]) setCode(fileTarget(files[0]));
          else return;
        }
        setFull(true);
      },
    };
  }, [drafts, setState, files, split, expanded, code, reveal, current, full, origin, reopen]);
}

const Focus = createContext<ReviewFocus | null>(null);
export const ReviewFocusProvider = Focus.Provider;

export function useReviewFocus(): ReviewFocus {
  const focus = useContext(Focus);
  if (!focus) throw new Error('useReviewFocus needs a ReviewFocusProvider');
  return focus;
}
