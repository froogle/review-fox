import {
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';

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
import { DraftEditsProvider, useDropGoneDraftEdits } from '../sessionState/draftEdits';
import { type DraftsApi, useDrafts } from '../sessionState/draftQueue';
import { type ExpandedBody, ExpandedBodyProvider } from '../sessionState/expandedBody';
import { KeptPreviewProvider } from '../sessionState/keptPreview';
import { useRebase } from '../sessionState/rebase';
import { ReplyBoxesProvider } from '../sessionState/replyBoxes';
import {
  type ReviewFocus,
  ReviewFocusProvider,
  useReviewFocusState,
} from '../sessionState/reviewFocus';
import { SessionEventsProvider, useSessionEvents } from '../sessionState/sessionEvents';
import { SessionKindProvider } from '../sessionState/sessionWords';
import type { CodeAt } from '../ui/route';
import { askLeave } from '../ui/useBlockUnload';
import { useCodeViewUrl } from './codeViewUrl';
import { DraftsList } from './DraftsList';
import { ExpandedDraft } from './ExpandedDraft';
import { NewCommitsBanner } from './NewCommitsBanner';
import { nodeTarget } from './openNode';
import { RebaseStatus } from './RebaseStatus';
import { SessionHeader } from './SessionHeader';
import { PanelTab, useSessionPanels } from './sessionPanels';
import { SessionRail } from './SessionRail';
import { type MainView, ViewSwitch } from './ViewSwitch';

type SessionViewProps = {
  session: Session;
  onClosed: () => void;
  onLeave: () => void;
  onSession: (s: Session) => void;
  settings: ReactNode;
  codeAt?: CodeAt | null;
  onCodeAt?: (at: CodeAt | null, replace: boolean) => void;
  view?: MainView;
  onView?: (view: MainView) => void;
};

export function SessionView(props: SessionViewProps): JSX.Element {
  return (
    <SessionEventsProvider sessionId={props.session.id}>
      <SessionMapProvider sessionId={props.session.id}>
        <ReplyBoxesProvider>
          <DraftEditsProvider>
            <KeptPreviewProvider>
              <SessionLayout {...props} />
            </KeptPreviewProvider>
          </DraftEditsProvider>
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
  useDropGoneDraftEdits(session.id, [...drafts.drafts, ...drafts.followUps, ...drafts.suppressed]);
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

  const setClosing = useClosedElsewhere(() => onSession({ ...session, status: 'closed' }));

  async function close() {
    if (!(await askLeave())) return;
    setClosing(true);
    try {
      await postJson<Session>(`/api/sessions/${session.id}/close`);
    } catch (e) {
      setClosing(false);
      throw e;
    }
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
            view={view}
            onView={setView}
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
                  drafts={[...drafts.drafts, ...drafts.followUps]}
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
      const target = nodeTarget(node, files);
      open(chat ? { ...target, chat: 'selected' } : target);
    },
    [files, open],
  );
  const chatNode = useCallback((node: DiagramNode) => openNode(node, true), [openNode]);
  const chatNodes = useChatNodeIds(sessionId);
  const nodeChatUrl = useCallback(
    (nodeId: string) => `/api/sessions/${sessionId}/diagram/chat/${encodeURIComponent(nodeId)}`,
    [sessionId],
  );
  const chat = useChatTurns(nodeChatUrl, chatNodes.changed);
  const draftChatUrl = useCallback(
    (draftId: string) => `/api/sessions/${sessionId}/drafts/${draftId}/chat`,
    [sessionId],
  );
  const draftChat = useChatTurns(draftChatUrl);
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
        chat={draftChat}
      />
    ),
    [diagramDrafts, sessionId, files, threads, drafts, draftChat],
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
const IGNORE_CODE_AT = () => undefined;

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

function useClosedElsewhere(onClosedElsewhere: () => void) {
  const { closed } = useSessionEvents();
  const [closing, setClosing] = useState(false);
  const closedElsewhere = useEffectEvent(onClosedElsewhere);
  useEffect(() => {
    if (closed && !closing) closedElsewhere();
  }, [closed, closing]);
  return setClosing;
}
