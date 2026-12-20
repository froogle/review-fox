import { type JSX, type ReactNode, useState } from 'react';

import type { Session } from '../api';
import type { Rebase } from '../sessionState/rebase';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { sessionTitle, shortSha } from '../sessionState/sessionWords';
import { baseName } from '../ui/baseName';
import { Brand } from '../ui/Brand';
import { Spinner } from '../ui/Spinner';
import { LargePrBadge } from './LargePrBadge';
import { RefreshSnapshotButton } from './LocalSession';
import { PanelIcon, type SessionPanels } from './sessionPanels';

// The session header: Back, the rail toggle, the PR, the code view toggle and Close session.
// `settings` is the Settings gear, shown at its end.
export function SessionHeader({
  session,
  rebase,
  panels,
  focus,
  hasFiles,
  onLeave,
  onClose,
  settings,
}: {
  session: Session;
  rebase: Rebase;
  panels: SessionPanels;
  focus: ReviewFocus;
  hasFiles: boolean;
  onLeave: () => void;
  onClose: () => Promise<void>;
  settings: ReactNode;
}): JSX.Element {
  const { showRail } = panels;
  return (
    <header className="session-header">
      <Brand scale={1} />
      <BackButton focus={focus} onLeave={onLeave} />
      <button
        className="panel-toggle"
        aria-label="Agents and files"
        aria-pressed={showRail}
        onClick={panels.toggleRail}
        title={`${showRail ? 'Hide' : 'Show'} the agents and changed files ([)`}
      >
        <PanelIcon />
      </button>
      <SessionTitle session={session} />
      {session.kind === 'local' && <RefreshSnapshotButton rebase={rebase} />}
      <CodeViewToggle focus={focus} hasFiles={hasFiles} />
      <CloseButton onClose={onClose} />
      {settings}
    </header>
  );
}

function BackButton({ focus, onLeave }: { focus: ReviewFocus; onLeave: () => void }) {
  if (focus.full && focus.code) {
    const to = focus.split ? 'diagram' : 'drafts';
    return (
      <button
        className="btn-subtle"
        onClick={focus.close}
        title={`Close the code and go back to the ${to} (Esc)`}
      >
        ← Back to {to}
      </button>
    );
  }
  return (
    <button
      className="btn-subtle"
      onClick={onLeave}
      title="Leave this session open; its agents keep running"
    >
      ← Back
    </button>
  );
}

// Enters or leaves the code view; with nothing open and no changed files there is no code to show.
function CodeViewToggle({ focus, hasFiles }: { focus: ReviewFocus; hasFiles: boolean }) {
  const { full } = focus;
  return (
    <button
      aria-pressed={full}
      disabled={!full && !focus.code && !hasFiles}
      onClick={focus.toggleFull}
      title={full ? 'Leave the code view (Esc)' : 'Full-screen code with drafts beside their lines'}
    >
      Code view
    </button>
  );
}

// The PR (linked to GitHub when it has one), its size badge, and the repo, SHAs and worktree.
function SessionTitle({ session }: { session: Session }) {
  return (
    <>
      {session.prUrl !== null && (
        <a
          className="session-mark"
          href={session.prUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`PR #${session.prNumber} on GitHub`}
          title={`Open PR #${session.prNumber} on GitHub (new tab)`}
        >
          #
        </a>
      )}
      <h1 className="truncate">
        {session.prUrl === null ? (
          sessionTitle(session)
        ) : (
          <a
            className="session-title-link"
            href={session.prUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open this pull request on GitHub (new tab)"
          >
            {sessionTitle(session)}
          </a>
        )}
      </h1>
      <LargePrBadge key={session.headSha} sessionId={session.id} />
      <span className="session-meta mono faint truncate" title={session.worktreePath}>
        {baseName(session.repo)} · {shortSha(session.baseSha)}..
        {shortSha(session.headSha)}
      </span>
    </>
  );
}

function CloseButton({ onClose }: { onClose: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  async function close() {
    setPending(true);
    try {
      await onClose();
    } finally {
      setPending(false);
    }
  }
  return (
    <button className="btn-subtle" disabled={pending} onClick={() => void close()}>
      {pending && <Spinner />}
      Close session
    </button>
  );
}
