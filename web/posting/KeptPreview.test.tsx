import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DRAFTS_CHANGED_SINCE_PREVIEW, NOTHING_TO_POST } from '../../shared/review';
import { type Draft, parseApiJson, type PostedReview } from '../api';
import { SessionView } from '../session/SessionView';
import { unloadBlocked } from '../testing/beforeUnload';
import { aChangedFile, aDraft, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { callsTo, sentJson } from '../testing/fetchCalls';
import { SessionProviders } from '../testing/sessionProviders';
import { LeaveQuestion } from '../ui/LeaveQuestion';
import { PostReview } from './PostReview';

vi.mock('../code/DiffEditor', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }));

beforeEach(() => {
  localStorage.clear();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

const acceptedUserDraft = (over: Partial<Draft>): Draft =>
  aDraft({
    origin: 'user',
    agentRunId: null,
    severity: null,
    agentKey: null,
    agentName: null,
    state: 'accepted',
    file: 'src/app.ts',
    line: 2,
    endLine: 2,
    body: 'note',
    ...over,
  });

const DRAFTS = [acceptedUserDraft({ id: 7, body: 'Why uppercase?' })];

const previewOf = (drafts: Draft[], body: string) => ({
  comments: drafts
    .filter((d) => d.state === 'accepted')
    .map((d) => ({
      path: d.file,
      line: d.line,
      endLine: d.endLine,
      body: d.body,
      draftIds: [d.id],
    })),
  body,
  outsideDiff: '',
  summaryDraftIds: [],
  followUps: [],
  ownPr: false,
  leftOut: { undecided: 0, stale: 0 },
});

const POSTED: PostedReview = {
  id: 1,
  sessionId: 1,
  githubReviewId: '9',
  event: 'COMMENT',
  url: 'https://github.com/x',
  postedAt: '',
};

let serverDrafts: Draft[] = [];

type Answer = (build: number) => Promise<Response> | undefined;
const hangsFirst: Answer = (n) => (n === 1 ? new Promise(() => {}) : undefined);
const answersSecond =
  (response: Response): Answer =>
  (n) =>
    n === 2 ? Promise.resolve(response) : undefined;

function stubApi({
  drafts = DRAFTS,
  consolidate,
  plain,
  post,
  previous = [],
}: {
  drafts?: Draft[];
  consolidate?: Answer;
  plain?: Answer;
  post?: () => Promise<Response>;
  previous?: PostedReview[];
} = {}) {
  serverDrafts = drafts;
  const builds = { S: 0, P: 0 };
  const numbered = (body: 'S' | 'P') => (builds[body] === 1 ? body : `${body}${builds[body]}`);
  const fetchMock = vi.fn(async (sentTo: string, init?: RequestInit) => {
    const url = sentTo.replace(/^\/api\/sessions\/2\//, '/api/sessions/1/');
    if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(serverDrafts);
    const patched = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    if (patched && method === 'PATCH') {
      const id = Number(patched[1]);
      const change = parseApiJson<Partial<Draft>>(typeof init?.body === 'string' ? init.body : '');
      serverDrafts = serverDrafts.map((d) => (d.id === id ? { ...d, ...change } : d));
      return Response.json(serverDrafts.find((d) => d.id === id));
    }
    if (url === '/api/sessions/1/consolidated-preview' && method === 'POST') {
      builds.S++;
      return consolidate?.(builds.S) ?? Response.json(previewOf(serverDrafts, numbered('S')));
    }
    if (url === '/api/sessions/1/post-preview') {
      builds.P++;
      return plain?.(builds.P) ?? Response.json(previewOf(serverDrafts, numbered('P')));
    }
    if (url === '/api/sessions/1/posted-reviews' && method === 'POST')
      return post ? post() : Response.json(POSTED);
    if (url === '/api/sessions/1/posted-reviews' && method === 'GET')
      return Response.json(previous);
    if (url === '/api/sessions/1/remote-head')
      return Response.json({ headSha: NEW_HEAD, changed: true });
    if (url === '/api/sessions/1/rebase' && method === 'POST') {
      serverDrafts = serverDrafts.map((d) => (d.id === 7 ? { ...d, line: 5, endLine: 5 } : d));
      return Response.json({ ...session, headSha: NEW_HEAD });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const consolidations = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/consolidated-preview');
const plainLoads = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/post-preview', 'GET');
const draftLoads = (f: ReturnType<typeof stubApi>) => callsTo(f, '/api/sessions/1/drafts', 'GET');

const session = aSession();
const NEW_HEAD = 'c'.repeat(40);
const sessionView = (s = session) => (
  <SessionView
    session={s}
    settings={null}
    onClosed={() => {}}
    onLeave={() => {}}
    onSession={() => {}}
  />
);
const renderSession = () => render(sessionView());

async function reloadDrafts(drafts: Draft[]) {
  serverDrafts = drafts;
  const loads = () => draftLoads(vi.mocked(fetch)).length;
  const before = loads();
  FakeEventSource.all.emit('run', aRun({ status: 'done' }));
  await waitFor(() => expect(loads()).toBeGreaterThan(before));
  await act(async () => {});
}

const CHANGED = 'The drafts changed since this preview was built. Rebuild preview before posting.';
const MOVED =
  'The session moved to new commits since this preview was built. Rebuild preview before posting.';
const expectBlocked = () => {
  expect(changedNotice()).toBeTruthy();
  expect(postButton().disabled).toBe(true);
};
const movedNotice = () => within(dialog()).queryByText(MOVED);
const changedNotice = () => within(dialog()).queryByText(CHANGED);
const postButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Post review' });
const posts = (f: ReturnType<typeof stubApi>) => callsTo(f, '/api/sessions/1/posted-reviews');
async function tryToPost(user: User) {
  await user.click(postButton());
  within(dialog()).getByLabelText('Comment').focus();
  await user.keyboard('{Enter}');
}

type User = ReturnType<typeof userEvent.setup>;

const openDialog = async (user: User) =>
  user.click(await screen.findByRole('button', { name: 'Post review…' }));

async function openPreview(user: User) {
  await openDialog(user);
  await summary();
}

async function buildThenClose(user: User) {
  await openPreview(user);
  await user.keyboard('{Escape}');
}

const rebuildButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Rebuild preview' });
async function rebuild(user: User) {
  await user.click(rebuildButton());
  await within(dialog()).findByRole('button', { name: 'Rebuild preview' });
}
const replaceButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Replace edits' });
async function editThenRebuild(user: User) {
  await user.type(await summary(), ' mine');
  await user.click(rebuildButton());
}
const confirmRebuild = () =>
  within(dialog()).queryByRole('group', { name: 'Rebuild and replace your edits?' });

const dialog = () => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
const summary = () => screen.findByLabelText<HTMLTextAreaElement>('Review summary');
const commentBox = () =>
  within(dialog()).getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on src/app.ts:2' });

describe('the kept review preview (#15)', () => {
  it('opens again after Cancel with the edited summary and edited comment, without consolidating again', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderSession();

    await openDialog(user);
    await user.type(await summary(), ' extra');
    await user.type(commentBox(), '!');
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await openDialog(user);

    expect((await summary()).value).toBe('S extra');
    expect(commentBox().value).toBe('Why uppercase?!');
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps the edit and the Polish mine too tick when the drafts panel is hidden and shown', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByLabelText('Polish mine too'));
    await openDialog(user);
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /^Drafts/ }));
    expect(screen.queryByRole('complementary', { name: 'Drafts' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Drafts/ }));

    expect(screen.getByLabelText<HTMLInputElement>('Polish mine too').checked).toBe(true);
    await openDialog(user);
    expect((await summary()).value).toBe('S extra');
    expect(changedNotice()).toBeNull();
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps the review type, Post another review and the edited summary, and posts them', async () => {
    const fetchMock = stubApi({ previous: [POSTED] });
    const user = userEvent.setup();
    renderSession();

    await openPreview(user);
    await user.click(screen.getByLabelText('Request changes'));
    await user.click(screen.getByLabelText('Post another review'));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await openPreview(user);

    expect((await summary()).value).toBe('S extra');
    expect(screen.getByLabelText<HTMLInputElement>('Request changes').checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Post another review').checked).toBe(true);
    await user.click(postButton());
    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(posts(fetchMock)[0])).toMatchObject({
      event: 'REQUEST_CHANGES',
      body: 'S extra',
      another: true,
    });
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps an unconsolidated preview from Skip just the same', async () => {
    const fetchMock = stubApi({ consolidate: hangsFirst });
    const user = userEvent.setup();
    renderSession();

    await openDialog(user);
    await user.click(await screen.findByRole('button', { name: /Skip/ }));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await openDialog(user);

    expect((await summary()).value).toBe('P extra');
    expect(plainLoads(fetchMock)).toHaveLength(2);
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps an unconsolidated preview chosen after consolidation failed', async () => {
    const fetchMock = stubApi({
      consolidate: async () => Response.json({ error: 'Claude failed' }, { status: 502 }),
    });
    const user = userEvent.setup();
    renderSession();

    await openDialog(user);
    await user.click(await screen.findByRole('button', { name: 'Continue without Claude' }));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await openDialog(user);

    expect((await summary()).value).toBe('P extra');
    expect(plainLoads(fetchMock)).toHaveLength(2);
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('consolidates again after Cancel on the failure view of a first build', async () => {
    const fetchMock = stubApi({
      consolidate: (n) =>
        n === 1
          ? Promise.resolve(Response.json({ error: 'Claude failed' }, { status: 502 }))
          : undefined,
    });
    const user = userEvent.setup();
    renderSession();

    await openDialog(user);
    const failure = await within(dialog()).findByRole('alert');
    await user.click(within(failure).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await openPreview(user);

    expect((await summary()).value).toBe('S2');
    expect(consolidations(fetchMock)).toHaveLength(2);
  });

  describe("says when the drafts changed since the preview was built, and won't post until it is rebuilt", () => {
    const suggestion = acceptedUserDraft({
      id: 8,
      origin: 'agent',
      state: 'suggested',
      body: 'Agent note',
    });
    const followUp = acceptedUserDraft({
      id: 9,
      body: 'It still stands.',
      followUp: { threadNodeId: 'PRRT_1', commentId: '102' },
    });
    const cases: [string, (ds: Draft[]) => Draft[]][] = [
      ['a draft discarded', (ds) => ds.map((d) => (d.id === 7 ? { ...d, state: 'discarded' } : d))],
      [
        'only a suggested fix edited',
        (ds) => ds.map((d) => (d.id === 7 ? { ...d, suggestedFix: 'x()' } : d)),
      ],
      [
        'a draft made stale by a rebase',
        (ds) => ds.map((d) => (d.id === 7 ? { ...d, stale: true } : d)),
      ],
      ['a follow-up edited', (ds) => ds.map((d) => (d.id === 9 ? { ...d, body: 'Changed.' } : d))],
      [
        'a follow-up discarded',
        (ds) => ds.map((d) => (d.id === 9 ? { ...d, state: 'discarded' } : d)),
      ],
      [
        'a follow-up added',
        (ds) => [
          ...ds,
          { ...followUp, id: 10, followUp: { threadNodeId: 'PRRT_2', commentId: '5' } },
        ],
      ],
    ];
    it.each(cases)('%s', async (_, change) => {
      const drafts = [...DRAFTS, suggestion, followUp];
      stubApi({ drafts });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await reloadDrafts(change(drafts));
      await openPreview(user);

      expectBlocked();
    });

    it('a draft accepted in the panel', async () => {
      stubApi({ drafts: [...DRAFTS, suggestion] });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await user.click(await screen.findByRole('button', { name: 'Accept' }));
      await openPreview(user);

      expectBlocked();
    });

    it('a draft accepted after an empty preview: the rebuild notice, not the empty line', async () => {
      stubApi({
        drafts: [suggestion],
        consolidate: (n) =>
          n === 1 ? Promise.resolve(Response.json(previewOf([], ''))) : undefined,
      });
      const user = userEvent.setup();
      renderSession();
      const nothingToPost = () => within(dialog()).queryByText(NOTHING_TO_POST);
      await buildThenClose(user);

      await openPreview(user);
      expect(postButton().disabled).toBe(true);
      expect(nothingToPost()).toBeTruthy();
      await user.keyboard('{Escape}');

      await user.click(await screen.findByRole('button', { name: 'Accept' }));
      await openPreview(user);
      expect(changedNotice()).toBeTruthy();
      expect(nothingToPost()).toBeNull();

      await rebuild(user);
      expect(
        within(dialog()).getByRole('article', { name: 'Comment on src/app.ts:2' }),
      ).toBeTruthy();
      expect(postButton().disabled).toBe(false);
      expect(nothingToPost()).toBeNull();
    });

    it('Polish mine too ticked after a consolidated build', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await user.click(screen.getByLabelText('Polish mine too'));
      await openPreview(user);

      expectBlocked();
    });

    it('a draft accepted while the preview was being built', async () => {
      let resolve!: (r: Response) => void;
      stubApi({ consolidate: () => new Promise((r) => (resolve = r)) });
      const user = userEvent.setup();
      renderSession();
      await openDialog(user);
      await screen.findByText(/Consolidating drafts with Claude/);

      await reloadDrafts([...DRAFTS, acceptedUserDraft({ id: 11, body: 'Late' })]);
      resolve(Response.json(previewOf(DRAFTS, 'S')));
      await summary();

      expectBlocked();
    });

    it('posts nothing until Rebuild preview, which clears the notice', async () => {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await reloadDrafts(DRAFTS.map((d) => ({ ...d, body: 'Why not lowercase?' })));

      expectBlocked();
      await tryToPost(user);
      expect(posts(fetchMock)).toHaveLength(0);

      await rebuild(user);
      expect(changedNotice()).toBeNull();
      expect(postButton().disabled).toBe(false);

      await user.click(postButton());
      await within(dialog()).findByText(/Review posted/);
      expect(sentJson(posts(fetchMock)[0])).toMatchObject({ body: 'S mine' });
    });
  });

  it('shows no notice when the same drafts reload in another order', async () => {
    const drafts = [...DRAFTS, acceptedUserDraft({ id: 12, line: 3, body: 'Second' })];
    stubApi({ drafts });
    const user = userEvent.setup();
    renderSession();
    await buildThenClose(user);

    await reloadDrafts(drafts.toReversed());
    await openPreview(user);

    expect(changedNotice()).toBeNull();
    expect(postButton().disabled).toBe(false);
  });

  it('shows no notice on a plain preview when Polish mine too is ticked after it was built', async () => {
    stubApi({ consolidate: hangsFirst });
    const user = userEvent.setup();
    renderSession();
    await openDialog(user);
    await user.click(await screen.findByRole('button', { name: /Skip/ }));
    await summary();
    await user.keyboard('{Escape}');

    await user.click(screen.getByLabelText('Polish mine too'));
    await openPreview(user);

    expect(changedNotice()).toBeNull();
    expect(postButton().disabled).toBe(false);
  });

  describe('refuses to post a preview whose comments would land on the wrong lines', () => {
    it('after a rebase to new commits', async () => {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await user.click(await screen.findByRole('button', { name: 'Rebase session' }));
      await waitFor(() => expect(callsTo(fetchMock, '/api/sessions/1/rebase')).toHaveLength(1));
      await openPreview(user);

      expect(movedNotice()).toBeTruthy();
      expect(changedNotice()).toBeNull();
      expect(postButton().disabled).toBe(true);
      await tryToPost(user);
      expect(posts(fetchMock)).toHaveLength(0);

      await rebuild(user);
      expect(movedNotice()).toBeNull();
      await user.click(postButton());
      await within(dialog()).findByText(/Review posted/);
      const [posted] = callsTo(fetchMock, '/api/sessions/1/posted-reviews');
      expect(sentJson(posted)).toMatchObject({ comments: [{ line: 5, endLine: 5 }] });
    });

    it('after a draft in the preview moved to other lines on the same head', async () => {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await reloadDrafts(DRAFTS.map((d) => ({ ...d, line: 3, endLine: 3 })));
      await openPreview(user);

      expect(movedNotice()).toBeTruthy();
      expect(postButton().disabled).toBe(true);
      await tryToPost(user);
      expect(posts(fetchMock)).toHaveLength(0);
    });
  });

  describe('Rebuild preview', () => {
    const KEPT = "Your summary was kept. Claude's new summary was not used.";
    const keptNote = () => within(dialog()).queryByText(KEPT);

    it('rebuilds at once when the summary was not edited, and clears the notice', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);
      await user.click(screen.getByLabelText('Polish mine too'));
      await openPreview(user);
      expect(changedNotice()).toBeTruthy();

      await rebuild(user);
      expect((await summary()).value).toBe('S2');
      expect(keptNote()).toBeNull();
      expect(changedNotice()).toBeNull();
      expect(sentJson(consolidations(fetchMock)[1])).toEqual({ polishMine: true });

      await user.type(await summary(), 'x');
      await user.type(await summary(), '{Backspace}');
      await rebuild(user);
      expect((await summary()).value).toBe('S3');
      expect(confirmRebuild()).toBeNull();
      expect(consolidations(fetchMock)).toHaveLength(3);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it("keeps the rebuilt preview's left-out line when a refresh started before the rebuild answers after it", async () => {
      let answerRefresh = (_: Response) => {};
      const refresh = new Promise<Response>((resolve) => (answerRefresh = resolve));
      stubApi({
        plain: (n) => (n === 1 ? refresh : undefined),
        consolidate: answersSecond(
          Response.json({ ...previewOf(DRAFTS, 'S2'), leftOut: { undecided: 2, stale: 0 } }),
        ),
      });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);
      await openPreview(user);

      await rebuild(user);
      const line = "2 suggestions are still undecided and won't be posted.";
      expect((await within(dialog()).findByText(/won't be posted/)).textContent).toBe(line);
      await act(async () =>
        answerRefresh(
          Response.json({ ...previewOf(DRAFTS, 'P'), leftOut: { undecided: 4, stale: 0 } }),
        ),
      );

      expect(within(dialog()).getByText(/won't be posted/).textContent).toBe(line);
    });

    describe('shows no left-out line while the preview is flagged', () => {
      const undecidedAgain = DRAFTS.map((d) => ({ ...d, state: 'suggested' as const }));
      const leftOutOf = (body: string, undecided: number) =>
        Promise.resolve(
          Response.json({ ...previewOf(DRAFTS, body), leftOut: { undecided, stale: 0 } }),
        );
      const builtWithTwoUndecided = () =>
        stubApi({
          consolidate: (n) => (n === 1 ? leftOutOf('S', 2) : undefined),
          plain: () => leftOutOf('P', 1),
        });
      const statuses = () =>
        within(dialog())
          .queryAllByRole('status')
          .map((s) => s.textContent);

      it('when it is reopened flagged as changed', async () => {
        const fetchMock = builtWithTwoUndecided();
        const user = userEvent.setup();
        renderSession();
        await buildThenClose(user);
        await reloadDrafts(undecidedAgain);

        await openPreview(user);
        await waitFor(() => expect(plainLoads(fetchMock)).toHaveLength(1));
        await act(async () => {});

        expect(statuses()).toEqual([CHANGED]);
      });

      it('when a run finishes after it is reopened flagged as changed', async () => {
        const fetchMock = builtWithTwoUndecided();
        const user = userEvent.setup();
        renderSession();
        await buildThenClose(user);
        await reloadDrafts(undecidedAgain);
        await openPreview(user);
        await waitFor(() => expect(plainLoads(fetchMock)).toHaveLength(1));

        FakeEventSource.all.emit('run', aRun({ status: 'working' }));
        await reloadDrafts(undecidedAgain);
        await waitFor(() => expect(plainLoads(fetchMock)).toHaveLength(2));
        await act(async () => {});

        expect(statuses()).toEqual([CHANGED]);
      });

      it('when it is reopened flagged as moved', async () => {
        const fetchMock = builtWithTwoUndecided();
        const user = userEvent.setup();
        renderSession();
        await buildThenClose(user);
        await reloadDrafts(DRAFTS.map((d) => ({ ...d, line: 3, endLine: 3 })));

        await openPreview(user);
        await waitFor(() => expect(plainLoads(fetchMock)).toHaveLength(1));
        await act(async () => {});

        expect(statuses()).toEqual([MOVED]);
      });

      it("until Rebuild preview, then shows the rebuilt preview's counts", async () => {
        const fetchMock = stubApi({
          consolidate: (n) => leftOutOf(`S${n}`, n + 1),
          plain: () => leftOutOf('P', 1),
        });
        const user = userEvent.setup();
        renderSession();
        await buildThenClose(user);
        await user.click(screen.getByLabelText('Polish mine too'));
        await openPreview(user);
        await waitFor(() => expect(plainLoads(fetchMock)).toHaveLength(1));
        await act(async () => {});
        expect(statuses()).toEqual([CHANGED]);

        await rebuild(user);

        expect(statuses()).toEqual(["3 suggestions are still undecided and won't be posted."]);
      });
    });

    it("keeps the later refresh's left-out line when a run finishes while the reopen refresh is in flight", async () => {
      let answerReopenRefresh = (_: Response) => {};
      const reopenRefresh = new Promise<Response>((resolve) => (answerReopenRefresh = resolve));
      stubApi({
        plain: (n) =>
          n === 1
            ? reopenRefresh
            : Promise.resolve(
                Response.json({ ...previewOf(DRAFTS, 'P'), leftOut: { undecided: 4, stale: 0 } }),
              ),
      });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);
      await openPreview(user);

      FakeEventSource.all.emit('run', aRun({ status: 'working' }));
      await reloadDrafts(DRAFTS);
      const line = "4 suggestions are still undecided and won't be posted.";
      expect((await within(dialog()).findByText(/won't be posted/)).textContent).toBe(line);
      await act(async () =>
        answerReopenRefresh(
          Response.json({ ...previewOf(DRAFTS, 'P'), leftOut: { undecided: 6, stale: 0 } }),
        ),
      );

      expect(within(dialog()).getByText(/won't be posted/).textContent).toBe(line);
    });

    const ASK =
      'Rebuilding updates the comments and replaces your edits to them. Your summary stays.';
    const reworded = DRAFTS.map((d) => ({ ...d, body: 'Why not lowercase?' }));

    it('keeps your edited summary and the review type when it rebuilds, without asking', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await user.click(screen.getByLabelText('Request changes'));
      await reloadDrafts(reworded);
      expect(keptNote()).toBeNull();

      await rebuild(user);

      expect(keptNote()).toBeTruthy();
      expect(confirmRebuild()).toBeNull();
      expect(consolidations(fetchMock)).toHaveLength(2);
      expect(commentBox().value).toBe('Why not lowercase?');
      expect((await summary()).value).toBe('S mine');
      expect(screen.getByLabelText<HTMLInputElement>('Request changes').checked).toBe(true);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    describe("says when it kept your summary over Claude's new one", () => {
      async function keepSummaryOverClaudes(user: User) {
        await openPreview(user);
        await user.type(await summary(), ' mine');
        await reloadDrafts(reworded);
        await rebuild(user);
      }

      it('not when Claude’s new summary is exactly yours', async () => {
        stubApi({ consolidate: answersSecond(Response.json(previewOf(reworded, 'S mine'))) });
        const user = userEvent.setup();
        renderSession();

        await keepSummaryOverClaudes(user);

        expect(keptNote()).toBeNull();
      });

      it('not for a plain preview, where Claude wrote no summary', async () => {
        stubApi({
          consolidate: hangsFirst,
          plain: () => Promise.resolve(Response.json(previewOf(serverDrafts, ''))),
        });
        const user = userEvent.setup();
        renderSession();
        await openDialog(user);
        await user.click(await screen.findByRole('button', { name: /Skip/ }));
        await user.type(await summary(), 'mine');

        await rebuild(user);

        expect(keptNote()).toBeNull();
      });

      it('still after the dialog is closed and opened again', async () => {
        stubApi();
        const user = userEvent.setup();
        renderSession();
        await keepSummaryOverClaudes(user);

        await user.keyboard('{Escape}');
        await openPreview(user);

        expect(keptNote()).toBeTruthy();
      });

      it('until you type in the summary', async () => {
        stubApi();
        const user = userEvent.setup();
        renderSession();
        await keepSummaryOverClaudes(user);

        await user.type(await summary(), '!');

        expect(keptNote()).toBeNull();
      });

      it('until a later build drops no summary of Claude’s', async () => {
        stubApi({
          consolidate: (n) =>
            n === 3
              ? Promise.resolve(Response.json({ error: 'Claude failed' }, { status: 502 }))
              : undefined,
          plain: () => Promise.resolve(Response.json(previewOf(serverDrafts, ''))),
        });
        const user = userEvent.setup();
        renderSession();
        await keepSummaryOverClaudes(user);
        expect(keptNote()).toBeTruthy();

        await user.click(rebuildButton());
        const failure = await within(dialog()).findByRole('alert');
        await user.click(within(failure).getByRole('button', { name: 'Continue without Claude' }));

        await waitFor(() => expect(keptNote()).toBeNull());
      });
    });

    it('asks in the page before replacing an edited comment, and keeps your summary either way', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await user.type(commentBox(), '!');
      await reloadDrafts(reworded);

      await user.click(rebuildButton());
      const ask = confirmRebuild();
      if (!ask) throw new Error('expected the rebuild to ask first');
      expect(ask.textContent).toContain(ASK);
      await user.click(within(ask).getByRole('button', { name: 'Don’t rebuild' }));
      expect(consolidations(fetchMock)).toHaveLength(1);
      expect(commentBox().value).toBe('Why uppercase?!');
      expect((await summary()).value).toBe('S mine');

      await user.click(rebuildButton());
      await user.click(replaceButton());
      await waitFor(() => expect(commentBox().value).toBe('Why not lowercase?'));
      expect((await summary()).value).toBe('S mine');
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('shows the rebuilt comments outside the diff under your kept summary', async () => {
      stubApi({
        consolidate: (n) =>
          Promise.resolve(
            Response.json({ ...previewOf(serverDrafts, `S${n}`), outsideDiff: `Far note ${n}` }),
          ),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await reloadDrafts(reworded);

      await rebuild(user);

      const outside = within(dialog()).getByRole('region', { name: 'Comments outside the diff' });
      await waitFor(() => expect(outside.textContent).toContain('Far note 2'));
      expect(outside.textContent).not.toContain('Far note 1');
      expect((await summary()).value).toBe('S1 mine');
    });

    it('goes back to Comment when the rebuilt preview says the PR is your own', async () => {
      const fetchMock = stubApi({
        consolidate: answersSecond(Response.json({ ...previewOf(DRAFTS, 'S2'), ownPr: true })),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.click(screen.getByLabelText('Request changes'));

      await rebuild(user);
      await waitFor(async () => expect((await summary()).value).toBe('S2'));

      expect(screen.getByLabelText<HTMLInputElement>('Comment').checked).toBe(true);
      await user.click(postButton());
      await within(dialog()).findByText(/Review posted/);
      expect(sentJson(callsTo(fetchMock, '/api/sessions/1/posted-reviews')[0])).toMatchObject({
        event: 'COMMENT',
      });
    });

    it("shows consolidation's failure view when a rebuild fails, and the kept preview after its Cancel", async () => {
      stubApi({
        consolidate: answersSecond(Response.json({ error: 'Claude failed' }, { status: 502 })),
      });
      const user = userEvent.setup();
      renderSession();
      await openDialog(user);
      await editThenRebuild(user);

      const failure = await within(dialog()).findByRole('alert');
      expect(within(failure).getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(within(failure).getByRole('button', { name: 'Continue without Claude' })).toBeTruthy();
      await user.click(within(failure).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      await openPreview(user);
      expect((await summary()).value).toBe('S mine');
    });

    const TIDY_FAILED = "Claude couldn't tidy the review. You can post your comments as written.";
    const failsThenPlain = () =>
      stubApi({
        consolidate: answersSecond(Response.json({ error: 'Claude failed' }, { status: 502 })),
        plain: () => Promise.resolve(Response.json(previewOf(serverDrafts, ''))),
      });

    it('carries your edited summary and the changed comments on without Claude when a rebuild fails (#89)', async () => {
      failsThenPlain();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await reloadDrafts(reworded);

      await user.click(rebuildButton());
      const failure = await within(dialog()).findByRole('alert');
      expect(failure.textContent).toContain(TIDY_FAILED);
      await user.click(within(failure).getByRole('button', { name: 'Continue without Claude' }));

      await waitFor(() => expect(commentBox().value).toBe('Why not lowercase?'));
      expect((await summary()).value).toBe('S mine');
    });

    it("leaves the summary empty without Claude when a rebuild fails and you hadn't edited it (#89)", async () => {
      failsThenPlain();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await reloadDrafts(reworded);

      await user.click(rebuildButton());
      const failure = await within(dialog()).findByRole('alert');
      expect(failure.textContent).toContain(TIDY_FAILED);
      await user.click(within(failure).getByRole('button', { name: 'Continue without Claude' }));

      await waitFor(() => expect(commentBox().value).toBe('Why not lowercase?'));
      expect((await summary()).value).toBe('');
    });

    it("shows the plain preview's failure view when its rebuild fails, and the kept preview after its Cancel", async () => {
      stubApi({
        consolidate: () => new Promise(() => {}),
        plain: answersSecond(Response.json({ error: 'Nope' }, { status: 502 })),
      });
      const user = userEvent.setup();
      renderSession();
      await openDialog(user);
      await user.click(await screen.findByRole('button', { name: /Skip/ }));
      await editThenRebuild(user);

      const failure = await within(dialog()).findByRole('alert');
      expect(failure.textContent).toContain("Couldn't build the review preview");
      expect(within(failure).getByRole('button', { name: 'Retry' })).toBeTruthy();
      await user.click(within(failure).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      await openPreview(user);
      expect((await summary()).value).toBe('P mine');
    });

    it.each([
      ['consolidated', false],
      ['plain', true],
    ])(
      'keeps the %s preview when the dialog closes during a rebuild that answers later',
      async (_, isPlain) => {
        let answer!: () => void;
        const late = (n: number, body: string) =>
          n === 2
            ? new Promise<Response>((resolve) => {
                answer = () => resolve(Response.json(previewOf(DRAFTS, body)));
              })
            : undefined;
        const fetchMock = stubApi({
          consolidate: (n) => (isPlain && n === 1 ? new Promise(() => {}) : late(n, 'late')),
          plain: (n) => late(n, 'late'),
        });
        const user = userEvent.setup();
        renderSession();
        await openDialog(user);
        if (isPlain) await user.click(await screen.findByRole('button', { name: /Skip/ }));
        await editThenRebuild(user);
        const rebuildCall = fetchMock.mock.calls.at(-2);
        const signal = rebuildCall?.[1]?.signal;
        await user.keyboard('{Escape}');

        answer();
        await act(async () => {});
        await openPreview(user);

        expect(signal?.aborted).toBe(true);
        expect((await summary()).value).toBe(isPlain ? 'P mine' : 'S mine');
      },
    );

    it('is disabled with Post review while reviewers run', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);

      FakeEventSource.all.emit('run', aRun({ status: 'working' }));
      expect(within(dialog()).getByText(/Reviewers are still running/)).toBeTruthy();
      expect(rebuildButton().disabled).toBe(true);
      expect(postButton().disabled).toBe(true);

      FakeEventSource.all.emit('run', aRun({ status: 'done' }));
      expect(rebuildButton().disabled).toBe(false);
      expect(postButton().disabled).toBe(false);
    });

    it('keeps Replace edits disabled while reviewers run', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(commentBox(), '!');
      await user.click(rebuildButton());

      FakeEventSource.all.emit('run', aRun({ status: 'working' }));
      await waitFor(() => expect(replaceButton().disabled).toBe(true));

      FakeEventSource.all.emit('run', aRun({ status: 'done' }));
      await waitFor(() => expect(replaceButton().disabled).toBe(false));
    });
  });

  describe('after posting', () => {
    it('clears the kept preview once the review is posted, so the next one starts fresh', async () => {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');

      await user.click(postButton());
      expect(await within(dialog()).findByText(/Review posted/)).toBeTruthy();
      expect(consolidations(fetchMock)).toHaveLength(1);
      await user.click(within(dialog()).getByRole('button', { name: 'Close' }));
      await openPreview(user);

      expect((await summary()).value).toBe('S2');
      expect(consolidations(fetchMock)).toHaveLength(2);
    });

    it('clears it even when the browser closed the dialog during the post and the panel was hidden', async () => {
      let settle!: () => void;
      const fetchMock = stubApi({
        post: () =>
          new Promise((resolve) => {
            settle = () => resolve(Response.json(POSTED));
          }),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await user.click(postButton());
      await screen.findByText('Posting review to GitHub');
      act(() => dialog().close());
      await user.click(screen.getByRole('button', { name: /^Drafts/ }));

      await act(async () => settle());
      await user.click(screen.getByRole('button', { name: /^Drafts/ }));
      await openPreview(user);

      expect((await summary()).value).toBe('S2');
      expect(consolidations(fetchMock)).toHaveLength(2);
    });

    it('keeps the edits after a failed post', async () => {
      const fetchMock = stubApi({
        post: async () => Response.json({ error: 'GitHub said no' }, { status: 502 }),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await user.click(screen.getByLabelText('Request changes'));
      await user.click(postButton());
      await within(dialog()).findByRole('alert');

      await user.keyboard('{Escape}');
      await openPreview(user);

      expect((await summary()).value).toBe('S mine');
      expect(screen.getByLabelText<HTMLInputElement>('Request changes').checked).toBe(true);
      expect(consolidations(fetchMock)).toHaveLength(1);
    });

    it('points to Rebuild preview when the post is refused because the drafts changed, and reloads them', async () => {
      const fetchMock = stubApi({
        post: async () => Response.json({ error: DRAFTS_CHANGED_SINCE_PREVIEW }, { status: 409 }),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      const loadsBefore = draftLoads(fetchMock).length;

      await user.click(postButton());

      const alert = await within(dialog()).findByRole('alert');
      expect(alert.textContent).toContain('Rebuild preview');
      expect(alert.textContent).not.toContain('open it again');
      await waitFor(() => expect(draftLoads(fetchMock).length).toBeGreaterThan(loadsBefore));
      expect((await summary()).value).toBe('S mine');
    });

    it("shows the server's own message for another refusal, and reloads nothing", async () => {
      const fetchMock = stubApi({
        post: async () =>
          Response.json(
            { error: 'Two follow-ups reply to one thread; discard one' },
            { status: 409 },
          ),
      });
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      const loadsBefore = draftLoads(fetchMock).length;

      await user.click(postButton());

      const alert = await within(dialog()).findByRole('alert');
      expect(alert.textContent).toContain('Two follow-ups reply to one thread; discard one');
      expect(alert.textContent).not.toContain('Rebuild preview');
      expect(draftLoads(fetchMock)).toHaveLength(loadsBefore);
    });
  });

  describe('warns before an edited preview is thrown away (#86)', () => {
    const cancel = (user: User) =>
      user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));

    it('when the summary was edited', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await cancel(user);

      expect(unloadBlocked()).toBe(true);
    });

    it('not when nothing was edited', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await cancel(user);

      expect(unloadBlocked()).toBe(false);
    });

    it('when only an inline comment was edited', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(commentBox(), '!');
      await cancel(user);

      expect(unloadBlocked()).toBe(true);
    });

    it('not once the review is posted', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await user.click(postButton());
      await within(dialog()).findByText(/Review posted/);
      await user.click(within(dialog()).getByRole('button', { name: 'Close' }));

      expect(unloadBlocked()).toBe(false);
    });

    it('still after Rebuild preview keeps the edited summary', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await reloadDrafts(DRAFTS.map((d) => ({ ...d, body: 'Why not lowercase?' })));
      await rebuild(user);
      expect((await summary()).value).toBe('S mine');
      await cancel(user);

      expect(unloadBlocked()).toBe(true);
    });

    it('but lets you move between Drafts and Diagram without asking, and keeps warning', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      render(<LeaveQuestion />);
      await openPreview(user);
      await user.type(await summary(), ' mine');
      await cancel(user);
      const show = () => screen.getByRole('group', { name: 'Show' });

      await user.click(within(show()).getByRole('button', { name: 'Diagram' }));
      expect(
        within(show()).getByRole('button', { name: 'Diagram' }).getAttribute('aria-pressed'),
      ).toBe('true');
      await user.click(within(show()).getByRole('button', { name: /^Drafts/ }));
      expect(
        within(show())
          .getByRole('button', { name: /^Drafts/ })
          .getAttribute('aria-pressed'),
      ).toBe('true');

      expect(screen.queryByRole('dialog', { name: 'Leave this screen?' })).toBeNull();
      expect(unloadBlocked()).toBe(true);
    });
  });

  it("never shows another session's kept preview", async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    const postReview = (sessionId: number) => (
      <PostReview sessionId={sessionId} headSha="h" drafts={DRAFTS} reloadDrafts={() => {}} />
    );
    const { rerender } = render(postReview(1), { wrapper: SessionProviders });
    await openPreview(user);
    await user.type(await summary(), ' mine');
    await user.keyboard('{Escape}');

    rerender(postReview(2));
    await openPreview(user);

    expect(callsTo(fetchMock, '/api/sessions/2/consolidated-preview')).toHaveLength(1);
    expect(screen.queryByDisplayValue('S mine')).toBeNull();
  });

  it('forgets the kept preview when the session is left', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    const { unmount } = renderSession();
    await openPreview(user);
    await user.type(await summary(), ' mine');
    await user.keyboard('{Escape}');

    unmount();
    renderSession();
    await openPreview(user);

    expect((await summary()).value).toBe('S2');
    expect(consolidations(fetchMock)).toHaveLength(2);
  });

  it('opens a kept preview with focus on the dialog, so a second Enter presses nothing', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderSession();
    await buildThenClose(user);

    screen.getByRole('button', { name: 'Post review…' }).focus();
    await user.keyboard('{Enter}');
    await summary();
    expect(within(dialog()).getAllByRole('button')).not.toContain(document.activeElement);

    await user.keyboard('{Enter}');
    expect(consolidations(fetchMock)).toHaveLength(1);
    expect(confirmRebuild()).toBeNull();
  });
});
