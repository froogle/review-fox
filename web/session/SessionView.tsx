import { type JSX, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import {
  type ChangedFile,
  type DiagramNode,
  getJson,
  postJson,
  type ReviewThread,
  type ReviewThreadList,
  type Session,
} from '../api';
import { useChatTurns } from '../ask/chatTurns';
import { CodePane } from '../code/CodePane';
import { SessionMapProvider } from '../diagram/sessionMap';
import { SystemDiagram } from '../diagram/SystemDiagram';
import { type DraftsApi, useDrafts } from '../sessionState/draftQueue';
import { type ExpandedBody, ExpandedBodyProvider } from '../sessionState/expandedBody';
import { useRebase } from '../sessionState/rebase';
import { ReplyBoxesProvider } from '../sessionState/replyBoxes';
import {
  type CodeTab,
  type ReviewFocus,
  ReviewFocusProvider,
  useReviewFocusState,
} from '../sessionState/reviewFocus';
import { SessionEventsProvider } from '../sessionState/sessionEvents';
import { SessionKindProvider } from '../sessionState/sessionWords';
import type { CodeAt } from '../ui/route';
import { useCodeViewUrl } from './codeViewUrl';
import { DraftsList } from './DraftsList';
import { ExpandedDraft } from './ExpandedDraft';
import { NewCommitsBanner } from './NewCommitsBanner';
import { RebaseStatus } from './RebaseStatus';
import { SessionHeader } from './SessionHeader';
import { PanelTab, useSessionPanels } from './sessionPanels';
import { SessionRail } from './SessionRail';
import { type MainView, ViewSwitch } from './ViewSwitch';

// The session screen (spec §4): a full-viewport shell. Header with the PR; left rail with the
// agents and changed files; the main area shows the drafts list with posting in its footer, or,
// switched to Diagram, the map, which splits with a code pane when a node is opened (#78). The
// full-screen code view takes the main area over either.
type SessionViewProps = {
  session: Session;
  onClosed: () => void; // may come after the user has left (a slow close)
  onLeave: () => void; // Back: leaves the session open
  onSession: (s: Session) => void; // told about changes made here (rebase), also after leaving
  settings: ReactNode; // the Settings gear, shown at the end of the header
  // The full-screen code view's file and line in the URL (#73), and where to say it moved; a
  // session shown without a URL (a test of one part) leaves both out.
  codeAt?: CodeAt | null;
  onCodeAt?: (at: CodeAt | null, replace: boolean) => void;
  view?: MainView;
  onView?: (view: MainView) => void;
};

// The session's SSE stream is opened here, above everything that reads it (the drafts included).
// The reply boxes are held here too, above the drafts list (#7), and the session's map, shared by
// the full map and a draft's diagram (#81).
export function SessionView(props: SessionViewProps): JSX.Element {
  return (
    <SessionEventsProvider sessionId={props.session.id}>
      <SessionMapProvider sessionId={props.session.id}>
        <ReplyBoxesProvider>
          <SessionLayout {...props} />
        </ReplyBoxesProvider>
      </SessionMapProvider>
    </SessionEventsProvider>
  );
}

function SessionLayout({
  session: initial,
  onClosed,
  onLeave,
  onSession,
  settings,
  codeAt = null,
  onCodeAt = IGNORE_CODE_AT,
  view: routeView,
  onView,
}: SessionViewProps) {
  const [session, setSession] = useState(initial);
  const rebase = useRebase(session, (s) => {
    setSession(s);
    onSession(s);
  });
  const { files, filesError, threadList, setThreadList } = useChangedFiles(session);
  const drafts = useDrafts(session.id);
  const [ownView, setOwnView] = useState<MainView>('comments');
  const view = routeView ?? ownView;
  const setView = onView ?? setOwnView;
  const focus = useReviewFocusState(drafts, files, view === 'diagram');
  const [shownView, setShownView] = useState(view);
  if (shownView !== view) {
    setShownView(view);
    if (view === 'comments' && focus.code) focus.open(null);
  }
  const inFull = focus.full && !!focus.code;
  const panels = useSessionPanels(focus.full, inFull);

  useReloadOnNewHead(session.headSha, drafts.reload, focus.open);
  useCodeViewUrl(focus, files, codeAt, onCodeAt);

  async function close() {
    await postJson<Session>(`/api/sessions/${session.id}/close`);
    onClosed();
  }

  const { showRail } = panels;
  return (
    <SessionKindProvider value={session.kind}>
      <ReviewFocusProvider value={focus}>
        <div className={`session${showRail ? ' rail-open' : ''}`} style={panels.widths}>
          <SessionHeader
            session={session}
            rebase={rebase}
            panels={panels}
            focus={focus}
            hasFiles={(files ?? []).length > 0}
            onLeave={onLeave}
            onClose={close}
            settings={settings}
          />
          {session.kind !== 'local' && ( // #32: no PR, so no GitHub banner/threads/posting
            <NewCommitsBanner
              key={session.headSha}
              sessionId={session.id}
              onRebase={() => void rebase.start()}
              rebasing={rebase.busy}
            />
          )}
          <RebaseStatus session={session} rebase={rebase} />
          <div className="session-body">
            <PanelTab panels={panels} />
            {showRail && (
              <SessionRail
                railRef={panels.railEl}
                resize={panels.railWidth}
                session={session}
                drafts={drafts}
                rebase={rebase}
                files={files}
                filesError={filesError}
                focus={focus}
              />
            )}
            <div className="session-center">
              {!inFull && (
                <ViewSwitch
                  view={view}
                  onView={setView}
                  drafts={[...drafts.drafts, ...drafts.followUps]} // follow-ups are posted too (#24)
                />
              )}
              <SessionMain
                session={session}
                view={view}
                files={files}
                threadList={threadList}
                onThreads={setThreadList}
                drafts={drafts}
                focus={focus}
              />
            </div>
          </div>
        </div>
      </ReviewFocusProvider>
    </SessionKindProvider>
  );
}

// The main area: the drafts list or the map (split with the code pane when a node is open), or
// the full-screen code view over either. The list stays mounted, keeping its tab and scroll; the
// map is mounted once first shown, then kept, keeping its framing.
function SessionMain({
  session,
  view,
  files,
  threadList,
  onThreads,
  drafts,
  focus,
}: {
  session: Session;
  view: MainView;
  files: ChangedFile[] | null;
  threadList: ReviewThreadList | null;
  onThreads: (list: ReviewThreadList) => void;
  drafts: DraftsApi;
  focus: ReviewFocus;
}) {
  const { code, full, open } = focus;
  const sessionId = session.id;
  const [mapShown, setMapShown] = useState(view === 'diagram');
  if (view === 'diagram' && !mapShown) setMapShown(true);
  // Changed node -> its changed files as diffs; unchanged node (or a changed node whose files
  // don't match the diff) -> its files read-only. From its 💬, on the Chat tab (#42).
  const openNode = useCallback(
    (node: DiagramNode, chat = false) => {
      const inPr = new Map((files ?? []).map((f) => [f.path, f]));
      const tabOf = (path: string): CodeTab => {
        const diff = inPr.get(path);
        return diff ? { path, diff } : { path };
      };
      const changedTabs = node.files.filter((p) => inPr.has(p)).map(tabOf);
      const tabs = node.changed && changedTabs.length > 0 ? changedTabs : node.files.map(tabOf);
      const target = { title: node.label, tabs, active: tabs[0]?.path ?? '', nodeId: node.id };
      open(chat ? { ...target, chat: 'selected' } : target);
    },
    [files, open],
  );
  const chatNode = useCallback((node: DiagramNode) => openNode(node, true), [openNode]);
  const chatNodes = useChatNodeIds(sessionId);
  const chat = useChatTurns(sessionId, chatNodes.changed);
  // The diagram leaves out findings whose draft was suppressed (#22), so it sees those drafts too.
  const diagramDrafts = useMemo(
    () => [...drafts.drafts, ...drafts.suppressed],
    [drafts.drafts, drafts.suppressed],
  );
  const threads = threadList?.threads ?? NO_THREADS;
  const expandedBody = useCallback<ExpandedBody>(
    (draft, show) => (
      <ExpandedDraft
        draft={draft}
        show={show}
        drafts={drafts}
        badgeDrafts={diagramDrafts}
        sessionId={sessionId}
        files={files ?? NO_FILES}
        threads={threads}
      />
    ),
    [diagramDrafts, sessionId, files, threads, drafts],
  );
  return (
    <main
      className={`session-main view-${view}${code ? ' split' : ''}${full && code ? ' full' : ''}`}
    >
      <ExpandedBodyProvider value={expandedBody}>
        <DraftsList
          hidden={view !== 'comments' || (full && !!code)}
          session={session}
          drafts={drafts}
          focus={focus}
          threads={threadList}
          onThreads={onThreads}
        />
      </ExpandedBodyProvider>
      {mapShown && (
        <SystemDiagram
          sessionId={sessionId}
          openNodeId={code?.nodeId ?? null}
          onOpenNode={openNode}
          onChatNode={chatNode}
          chatNodeIds={chatNodes.ids}
          onMapChange={chatNodes.reload}
          drafts={diagramDrafts}
        />
      )}
      {code && (
        <CodePane
          sessionId={sessionId}
          files={files ?? []}
          threads={threads}
          drafts={drafts}
          chat={chat}
        />
      )}
    </main>
  );
}

// The nodes of the session's map with a chat thread (#45): loaded with each map (`reload`), then
// kept up to date by the Chat tab (`changed`: a first answer adds its node, Clear removes it).
// Each load or change bumps `version`; a list that comes back after a newer load or change is
// out of date and dropped.
function useChatNodeIds(sessionId: number) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const version = useRef(0);
  const reload = useCallback(() => {
    const v = ++version.current;
    getJson<{ nodeIds: string[] }>(`/api/sessions/${sessionId}/diagram/chat`).then(
      ({ nodeIds }) => {
        if (version.current === v) setIds(new Set(nodeIds));
      },
      () => {
        // Ignored: the dots are a hint, and the map works without them.
      },
    );
  }, [sessionId]);
  const changed = useCallback((nodeId: string, has: boolean) => {
    version.current++;
    setIds((old) => {
      const next = new Set(old);
      if (has) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  }, []);
  return { ids, reload, changed };
}

// After a rebase the drafts have moved (or been flagged) and the open file's diff is stale.
function useReloadOnNewHead(headSha: string, reloadDrafts: () => void, open: ReviewFocus['open']) {
  const shownHead = useRef(headSha);
  useEffect(() => {
    if (shownHead.current === headSha) return;
    shownHead.current = headSha;
    open(null);
    reloadDrafts();
  }, [headSha, reloadDrafts, open]);
}

const NO_THREADS: ReviewThread[] = [];
const NO_FILES: ChangedFile[] = [];
const IGNORE_CODE_AT = () => {
  // No URL to write.
};

// The session's changed files and, for a PR, its GitHub review threads (null until loaded, or if
// they can't be); reloaded when the head moves, and replaced by a thread action's list (#81).
function useChangedFiles(session: Session) {
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [threadList, setThreadList] = useState<ReviewThreadList | null>(null);
  useEffect(() => {
    setFilesError(null);
    getJson<ChangedFile[]>(`/api/sessions/${session.id}/files`).then(setFiles, (e: unknown) => {
      setFiles([]);
      setFilesError(errorMessage(e));
    });
    if (session.kind !== 'local')
      // no PR, so no GitHub review threads (#36)
      // The threads are extra context: without them the review shows none.
      getJson<ReviewThreadList>(`/api/sessions/${session.id}/review-threads`).then(
        setThreadList,
        () => setThreadList(null),
      );
  }, [session.id, session.headSha, session.kind]);
  return { files, filesError, threadList, setThreadList };
}
