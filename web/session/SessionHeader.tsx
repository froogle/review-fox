import type { JSX, ReactNode } from 'react';

import type { Session } from '../api';
import type { Rebase } from '../sessionState/rebase';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { sessionTitle, shortSha } from '../sessionState/sessionWords';
import { baseName } from '../ui/baseName';
import { Brand } from '../ui/Brand';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { askViewChange } from '../ui/useBlockUnload';
import { LargePrBadge } from './LargePrBadge';
import { RefreshSnapshotButton } from './LocalSession';
import { PanelIcon, type SessionPanels } from './sessionPanels';
import type { MainView } from './ViewSwitch';

export function SessionHeader({
  session,
  rebase,
  panels,
  focus,
  hasFiles,
  view,
  onView,
  onLeave,
  onClose,
  settings,
}: {
  session: Session;
  rebase: Rebase;
  panels: SessionPanels;
  focus: ReviewFocus;
  hasFiles: boolean;
  view: MainView;
  onView: (view: MainView) => void;
  onLeave: () => void;
  onClose: () => Promise<void>;
  settings: ReactNode;
}): JSX.Element {
  const { showRail } = panels;
  return (
    <header className="session-header">
      <Brand scale={1} />
      <BackButton focus={focus} view={view} onView={onView} onLeave={onLeave} />
      <button
        className="panel-toggle"
        aria-label="Agents and files"
        aria-pressed={showRail}
        onClick={panels.toggleRail}
        title={`${showRail ? 'Hide' : 'Show'} the agents and changed files ([)`}
      >
        <PanelIcon />
        <span className="panel-words">Agents &amp; files</span>
      </button>
      <SessionTitle session={session} />
      {session.kind === 'local' && <RefreshSnapshotButton rebase={rebase} />}
      <CodeViewToggle focus={focus} hasFiles={hasFiles} />
      <CloseButton onClose={onClose} />
      {settings}
    </header>
  );
}

function BackButton({
  focus,
  view,
  onView,
  onLeave,
}: {
  focus: ReviewFocus;
  view: MainView;
  onView: (view: MainView) => void;
  onLeave: () => void;
}) {
  if (focus.full && focus.code) {
    const to = focus.split ? 'diagram' : 'drafts';
    return (
      <button
        className="btn-subtle"
        onClick={() => void askViewChange().then((ok) => ok && focus.close())}
        title={`Close the code and go back to the ${to} (Esc)`}
      >
        ← <span className="back-words">Back to {to}</span>
      </button>
    );
  }
  if (view === 'diagram') {
    return (
      <button
        className="btn-subtle"
        onClick={() => void askViewChange().then((ok) => ok && onView('comments'))}
        title="Go back to the drafts"
      >
        ← <span className="back-words">Drafts</span>
      </button>
    );
  }
  return (
    <button
      className="btn-subtle"
      onClick={onLeave}
      title="Leave this session open; its agents keep running"
    >
      ← <span className="back-words">Back</span>
    </button>
  );
}

function CodeViewToggle({ focus, hasFiles }: { focus: ReviewFocus; hasFiles: boolean }) {
  const { full } = focus;
  return (
    <button
      aria-pressed={full}
      disabled={!full && !focus.code && !hasFiles}
      onClick={full ? undefined : focus.toggleFull}
      title={full ? 'Showing the code view' : 'Full-screen code with drafts beside their lines'}
    >
      Code view
    </button>
  );
}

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
      <span className="session-meta mono faint" title={session.worktreePath}>
        <span className="session-meta-words truncate">
          {baseName(session.repo)} · {shortSha(session.baseSha)}..
          {shortSha(session.headSha)}
        </span>
      </span>
    </>
  );
}

function CloseButton({ onClose }: { onClose: () => Promise<void> }) {
  const { pending, error, run } = useAction(onClose);
  return (
    <>
      <button className="btn-subtle" disabled={pending} onClick={() => void run()}>
        {pending && <Spinner />}
        Close session
      </button>
      {error !== null && <span role="alert">Could not close the session: {error}</span>}
    </>
  );
}
