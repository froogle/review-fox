import { type JSX, type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react';

import { FOX_PEEK } from '../../shared/foxSprites';
import type { ChangedFile, ReviewThread } from '../api';
import { ChatThread } from '../ask/ChatThread';
import type { ChatTurns } from '../ask/chatTurns';
import { where } from '../ask/ExplainPanel';
import type { DraftsApi } from '../sessionState/draftQueue';
import {
  type CodeView,
  type ExplainOrigin,
  fileTarget,
  useReviewFocus,
} from '../sessionState/reviewFocus';
import { modalIsOpen } from '../sessionState/shortcuts';
import { baseName } from '../ui/baseName';
import { Fox } from '../ui/Fox';
import { Icon } from '../ui/Icon';
import { ResizeHandle, useResizableWidth } from '../ui/resizable';
import { askViewChange } from '../ui/useBlockUnload';
import { CodeFileView } from './CodeFileView';
import { tabLabels } from './tabLabels';
import {
  THREAD_MODES,
  type ThreadDisplay,
  type ThreadMode,
  useThreadDisplay,
} from './threadDisplay';

export function CodePane({
  sessionId,
  files,
  threads,
  drafts,
  chat,
}: {
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
  drafts: DraftsApi;
  chat: ChatTurns; // the session's node chats, for the Chat tab
}): JSX.Element {
  // The pane is only shown with code open.
  const focus = useReviewFocus();
  const view = focus.code;
  if (!view) throw new Error('CodePane needs open code');
  const full = focus.full;
  const tab = view.tabs.find((t) => t.path === view.active) ?? view.tabs[0];
  const chatNode = view.chat === 'selected' ? view.nodeId : null;
  const pane = useRef<HTMLElement | null>(null);
  const resize = useResizableWidth(pane, {
    storageKey: WIDTH_KEY,
    min: MIN_WIDTH,
    handleSide: 'left',
    room: (el) => (el.parentElement?.clientWidth ?? 0) - MIN_DIAGRAM,
  });

  const [closing, startClosing] = useClosing(focus.close, pane);
  const display = useThreadDisplay();

  return (
    <section
      ref={pane}
      aria-label={`Code of ${view.title}`}
      className={`code-pane${closing ? ' closing' : ''}${full ? ' full' : ''}`}
      style={full ? undefined : { width: resize.width ?? DEFAULT_WIDTH }}
    >
      {!full && (
        <ResizeHandle resize={resize} label="Resize code view" className="code-pane-resize" />
      )}
      <div className="code-pane-bar">
        {full && <FileNav files={files} active={view.active} />}
        {view.tabs.every((t) => t.path !== view.title) && (
          <span className="code-pane-title truncate" title={view.title}>
            {view.title}
          </span>
        )}
        {full && view.tabs.length === 1 && !view.chat ? (
          <span className="code-pane-fill" />
        ) : (
          <CodeTabs
            view={view}
            selected={chatNode === null ? tab?.path : undefined}
            onOpen={(path) =>
              focus.open({ ...view, active: path, ...(view.chat && { chat: 'open' }) })
            }
            onChat={() => focus.open({ ...view, chat: 'selected' })}
          />
        )}
        {threads.length > 0 && <ThreadModeSelect display={display} />}
        <PaneControls
          full={full}
          split={focus.split}
          onToggleFull={focus.toggleFull}
          onClose={startClosing}
        />
      </div>
      {focus.origin && (
        <BackBar origin={focus.origin} onBack={focus.back} onDismiss={focus.dismissBack} />
      )}
      <div role="tabpanel" className="code-pane-body">
        {chatNode !== null && (
          <ChatThread
            key={chatNode}
            threadKey={chatNode}
            label={view.title}
            placeholder="What it does, how it talks to its neighbours, what could break…"
            chat={chat}
            autoFocus
            holdText
          />
        )}
        {chatNode === null &&
          (tab ? (
            <CodeFileView
              key={tab.path}
              sessionId={sessionId}
              tab={tab}
              threads={threads}
              display={display}
              drafts={drafts}
            />
          ) : (
            <div className="empty-state">
              <Fox sprite={FOX_PEEK} />
              <strong>No files</strong>
              The Cartographer listed no files in this repo for {view.title}.
            </div>
          ))}
      </div>
    </section>
  );
}

function useClosing(
  close: () => void,
  pane: RefObject<HTMLElement | null>,
): [closing: boolean, startClosing: () => void] {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const startClosing = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (await askViewChange()) setClosing(true);
    else closingRef.current = false;
  };
  const onClosed = useEffectEvent(close);
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => onClosed(), 160);
    return () => clearTimeout(t);
  }, [closing]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || modalIsOpen()) return;
      const t = e.target;
      if (
        t instanceof Element &&
        t.closest('textarea, input, select, .monaco-editor') &&
        !pane.current?.contains(t)
      )
        return;
      e.preventDefault();
      void startClosing();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pane]);
  return [closing, startClosing];
}

// After following a reference from an explanation (#68): back to where it was, reopened.
function BackBar({
  origin,
  onBack,
  onDismiss,
}: {
  origin: ExplainOrigin;
  onBack: () => void;
  onDismiss: () => void;
}) {
  const name = baseName(origin.path);
  return (
    <div className="explain-back">
      <button
        className="btn-subtle explain-back-to truncate"
        title={`Back to ${where(origin.path, origin.range)} and its explanation`}
        onClick={onBack}
      >
        ← Back to Explain <code>{where(name, origin.range)}</code>
      </button>
      <button
        className="btn-subtle"
        aria-label="Dismiss Back to Explain"
        title="Dismiss"
        onClick={onDismiss}
      >
        ✕
      </button>
    </div>
  );
}

// The code view's way through the PR's changed files: previous, next, or pick one.
function FileNav({ files, active }: { files: ChangedFile[]; active: string }) {
  const focus = useReviewFocus();
  const at = files.findIndex((f) => f.path === active);
  const openFile = (f: ChangedFile | undefined) => {
    if (f) focus.open(fileTarget(f));
  };
  const step = (by: number) => openFile(files[Math.max(0, Math.min(files.length - 1, at + by))]);
  return (
    <span className="code-pane-nav">
      <button
        className="btn-subtle"
        aria-label="Previous changed file"
        title="Previous changed file"
        disabled={at <= 0}
        onClick={() => step(-1)}
      >
        ‹
      </button>
      <button
        className="btn-subtle"
        aria-label="Next changed file"
        title="Next changed file"
        disabled={at >= files.length - 1}
        onClick={() => step(1)}
      >
        ›
      </button>
      <select
        aria-label="Changed file"
        className="code-pane-picker mono"
        value={at === -1 ? '' : active}
        onChange={(e) => openFile(files.find((f) => f.path === e.target.value))}
      >
        {at === -1 && <option value="">{active} (not changed)</option>}
        {files.map((f) => (
          <option key={f.path} value={f.path}>
            {f.path}
          </option>
        ))}
      </select>
    </span>
  );
}

// One tab per open file; a file the PR didn't change is read-only. Then the Chat tab, when the
// node was opened from its 💬 (selected when `selected` is undefined).
function CodeTabs({
  view,
  selected,
  onOpen,
  onChat,
}: {
  view: CodeView;
  selected: string | undefined;
  onOpen: (path: string) => void;
  onChat: () => void;
}) {
  const labels = tabLabels(view.tabs.map((t) => t.path));
  return (
    <div role="tablist" aria-label="Files" className="code-tabs">
      {view.tabs.map((t) => (
        <button
          key={t.path}
          role="tab"
          aria-label={t.path}
          aria-selected={t.path === selected}
          className={`code-tab mono${t.diff ? '' : ' read-only'}`}
          title={t.diff ? `${t.path} (changed)` : `${t.path} (unchanged, read-only)`}
          onClick={() => onOpen(t.path)}
        >
          <span className="truncate-start">
            <bdi>{labels.get(t.path)}</bdi>
          </span>
        </button>
      ))}
      {view.chat && (
        <button
          role="tab"
          aria-selected={view.chat === 'selected'}
          className="code-tab"
          title="Ask Claude about this component"
          onClick={onChat}
        >
          Chat
        </button>
      )}
    </div>
  );
}

function PaneControls({
  full,
  split,
  onToggleFull,
  onClose,
}: {
  full: boolean;
  split: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}) {
  return (
    <>
      {split && (
        <button
          className="btn-subtle code-pane-close"
          aria-label={full ? 'Code beside the diagram' : 'Expand to code view'}
          title={
            full
              ? 'Back to the split: the code beside the diagram'
              : 'Full-screen code with drafts beside their lines'
          }
          onClick={onToggleFull}
        >
          <ExpandIcon shrink={full} />
        </button>
      )}
      {!full && (
        <button
          className="btn-subtle code-pane-close"
          aria-label="Close code view"
          title="Back to the full diagram (Esc)"
          onClick={onClose}
        >
          ✕
        </button>
      )}
    </>
  );
}

// The code bar's "GitHub comments" select: All, Collapsed or Hidden.
function ThreadModeSelect({ display }: { display: ThreadDisplay }) {
  return (
    <label className="code-pane-comments" title="Existing GitHub review comments in the code">
      <span className="faint">GitHub comments</span>
      <select
        aria-label="Show GitHub comments"
        value={display.state.mode}
        onChange={(e) => {
          const picked = THREAD_MODES.find((m) => m === e.target.value);
          if (picked) display.setMode(picked);
        }}
      >
        {THREAD_MODES.map((m) => (
          <option key={m} value={m}>
            {MODE_LABELS[m]}
          </option>
        ))}
      </select>
    </label>
  );
}

const MODE_LABELS: Record<ThreadMode, string> = {
  all: 'All',
  collapsed: 'Collapsed',
  hidden: 'Hidden',
};

function ExpandIcon({ shrink }: { shrink: boolean }) {
  return (
    <Icon size={14} strokeWidth={1.5}>
      {shrink ? (
        <path d="M2.5 6H6V2.5M13.5 6H10V2.5M2.5 10H6v3.5M13.5 10H10v3.5" />
      ) : (
        <path d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10" />
      )}
    </Icon>
  );
}

// Both also in web/code/code.css (.code-pane), with their sum where the code covers the map.
const MIN_WIDTH = 360;
const MIN_DIAGRAM = 240; // the diagram keeps at least this much beside the pane
const DEFAULT_WIDTH = '58%';
const WIDTH_KEY = 'review-fox.codePaneWidth';
