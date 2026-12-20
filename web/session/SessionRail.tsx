import { type JSX, type RefObject, useEffect, useRef, useState } from 'react';

import { AgentSidebar } from '../agents/AgentSidebar';
import type { ChangedFile, Session } from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { Rebase } from '../sessionState/rebase';
import { firstChangedLine, type ReviewFocus } from '../sessionState/reviewFocus';
import { Credit } from '../ui/Credit';
import { type Resize, ResizeHandle } from '../ui/resizable';
import { Skeleton } from '../ui/Skeleton';
import { shortPath } from './shortPath';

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
          onSelect={(f) => openInCodeView(f.path, firstChangedLine(f))}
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
                title={fullPath(f)}
              >
                <small title={f.status} aria-hidden>
                  {f.status.charAt(0).toUpperCase()}
                </small>
                <span className="visually-hidden">
                  {f.status} {fullPath(f)}
                </span>{' '}
                <FilePath path={f.path} />{' '}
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

const fullPath = (f: ChangedFile) => (f.oldPath === null ? f.path : `${f.oldPath} → ${f.path}`);

function FilePath({ path }: { path: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    const one = probe.current;
    if (el === null || one === null) return;
    const watch = new ResizeObserver(() => {
      const ch = one.getBoundingClientRect().width;
      setFit(ch > 0 ? Math.floor(el.clientWidth / ch) : null);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const { folder, name } = shortPath(path, fit);
  return (
    <span ref={box} className="file-path" aria-hidden>
      <span ref={probe} className="file-path-probe">
        0
      </span>
      {folder !== '' && <span className="file-folder">{folder}</span>}
      <span className="file-name">{name}</span>
    </span>
  );
}
