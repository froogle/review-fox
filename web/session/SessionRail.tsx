import type { JSX, RefObject } from 'react';

import { AgentSidebar } from '../agents/AgentSidebar';
import type { ChangedFile, Session } from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { Rebase } from '../sessionState/rebase';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { Credit } from '../ui/Credit';
import { type Resize, ResizeHandle } from '../ui/resizable';
import { Skeleton } from '../ui/Skeleton';

// The session's left rail: the agents, the changed files (each opens in the full-screen code
// view), and the credit at its foot; its resize handle follows it.
export function SessionRail({
  railRef,
  resize,
  session,
  drafts,
  rebase,
  files,
  filesError,
  focus: { code, openInCodeView },
}: {
  railRef: RefObject<HTMLElement | null>;
  resize: Resize;
  session: Session;
  drafts: DraftsApi;
  rebase: Rebase;
  files: ChangedFile[] | null;
  filesError: string | null;
  focus: ReviewFocus;
}): JSX.Element {
  return (
    <>
      <nav ref={railRef} className="session-rail" aria-label="Session">
        <AgentSidebar session={session} drafts={drafts} rebase={rebase} />
        <ChangedFiles
          files={files}
          error={filesError}
          selected={code?.nodeId === null ? code.active : null}
          onSelect={(f) => openInCodeView(f.path, 1)}
        />
        <Credit />
      </nav>
      <ResizeHandle resize={resize} label="Resize agents and files" className="rail-resize" />
    </>
  );
}

function ChangedFiles({
  files,
  error,
  selected,
  onSelect,
}: {
  files: ChangedFile[] | null;
  error: string | null;
  selected: string | null;
  onSelect: (f: ChangedFile) => void;
}) {
  return (
    <section className="rail-section">
      <h2>Changed files {files && <span className="faint">{files.length}</span>}</h2>
      {error !== null && <p role="alert">Could not load the changed files: {error}</p>}
      {files === null ? (
        <Skeleton label="Loading changed files" rows={2} />
      ) : (
        <ul aria-label="Changed files" className="rows file-rows">
          {files.map((f) => (
            <li key={f.path}>
              <button
                onClick={() => onSelect(f)}
                aria-current={f.path === selected || undefined}
                title={f.path}
              >
                <small>{f.status}</small>{' '}
                <span className="truncate">
                  {f.oldPath === null ? f.path : `${f.oldPath} → ${f.path}`}
                </span>{' '}
                {f.binary ? (
                  <small>binary</small>
                ) : (
                  <small>
                    +{f.additions} −{f.deletions}
                  </small>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
