import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { LineRange, SessionStep } from '../api';
import { App } from '../App';
import { aChangedFile, aDraft, aRepoPrs, aRun, aSession } from '../testing/builders';

vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: { onSelectLines?: (r: LineRange) => void }) => (
    <button onClick={() => p.onSelectLines?.({ line: 3, endLine: 5 })}>
      select head lines 3-5
    </button>
  ),
}));

const step = (label: string): SessionStep => ({
  label,
  status: 'done',
  startedAt: null,
  finishedAt: null,
});

const local = aSession({
  kind: 'local',
  prNumber: 0,
  baseRef: 'origin/main',
  title: 'Local changes on mywork',
  worktreePath: '/home/.review-fox/worktrees/other-local-1',
  steps: ['Snapshotting working tree', 'Computing merge-base', 'Creating worktree'].map(step),
});

const pr = aSession({ id: 2 });

const markdown =
  '# Review: Local changes on mywork\n\n## Comments\n\n### `a.ts:1`\n\nRename this.\n';

const running = {
  status: 'running',
  fromHead: local.headSha,
  steps: [],
  error: null,
  result: null,
};

interface Api {
  sessions?: object[];
  refresh?: object;
  drafts?: object[];
}

function stubApi({ sessions = [], refresh = running, drafts = [] }: Api = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${url}`;
    if (route === 'GET /api/repos')
      return Response.json([{ path: '/dev/other', name: 'other', lastOpened: null }]);
    if (route === 'POST /api/repos/open') return Response.json({ ok: true });
    if (route === 'GET /api/sessions') return Response.json(sessions);
    if (route === `GET /api/repo-prs?repo=${encodeURIComponent('/dev/other')}`)
      return Response.json(aRepoPrs());
    if (route === `GET /api/local-bases?repo=${encodeURIComponent('/dev/other')}`) {
      return Response.json({
        defaultBase: 'origin/main',
        branch: 'mywork',
        branches: ['main', 'mywork', 'origin/main'],
      });
    }
    if (route === 'POST /api/local-sessions' || route === 'GET /api/sessions/1')
      return Response.json(local);
    if (route === 'GET /api/sessions/1/files') return Response.json([aChangedFile()]);
    if (route === 'GET /api/sessions/1/drafts') return Response.json(drafts);
    if (route.startsWith('GET /api/sessions/1/diff?path=')) {
      return Response.json({
        path: 'src/app.ts',
        oldPath: null,
        base: 'a\n',
        head: 'b\n',
        binary: false,
      });
    }
    if (route === 'GET /api/sessions/1/export') return Response.json({ markdown, comments: 1 });
    if (route === 'POST /api/sessions/1/refresh-snapshot') {
      return Response.json({ ...local, rebase: refresh });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// The JSON body the UI sent.
function sentBody(init?: RequestInit): string {
  if (typeof init?.body !== 'string') throw new TypeError('expected a JSON request body');
  return init.body;
}

const calls = (f: ReturnType<typeof stubApi>, url: string, method = 'POST') =>
  f.mock.calls.filter(([u, init]) => u === url && (init?.method ?? 'GET') === method);

async function openLocalSession(api: Parameters<typeof stubApi>[0] = {}) {
  const fetchMock = stubApi(api);
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: /other/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Start reviewing my changes' }));
  await screen.findByRole('heading', { name: 'Local changes on mywork against origin/main' });
  return fetchMock;
}

describe('reviewing local changes', () => {
  it('offers local review on a repo page; it defaults to the merge-base with the default branch', async () => {
    const fetchMock = stubApi();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /other/ }));

    await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));

    const base = await screen.findByRole<HTMLInputElement>('combobox', { name: /Base/ });
    expect(base.value).toBe('origin/main');
    await userEvent.clear(base);
    await userEvent.type(base, 'main');
    await userEvent.click(screen.getByRole('button', { name: 'Start reviewing my changes' }));

    await screen.findByRole('heading', { name: 'Local changes on mywork against origin/main' });
    expect(
      calls(fetchMock, '/api/local-sessions').map(([, init]): unknown =>
        JSON.parse(sentBody(init)),
      ),
    ).toEqual([{ repo: '/dev/other', base: 'main' }]);
  });

  it('marks local and PR sessions in the open sessions list', async () => {
    stubApi({ sessions: [local, pr] });
    render(<App />);
    const list = await screen.findByRole('list', { name: 'Open sessions' });
    const items = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(items[0]).toMatch(/^Local\s*Local changes on mywork/);
    expect(items[1]).toMatch(/^PR #7\s*Add feature/);
  });

  it('replaces posting with Export review and the new-commits banner with Refresh snapshot', async () => {
    const fetchMock = await openLocalSession();

    expect(screen.queryByRole('button', { name: /Post review/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh snapshot' }));
    expect(calls(fetchMock, '/api/sessions/1/refresh-snapshot')).toHaveLength(1);
    expect(calls(fetchMock, '/api/sessions/1/remote-head', 'GET')).toHaveLength(0);
  });

  it('words the shared UI for local changes: exported, not posted; these changes, not this PR', async () => {
    const queuedMap = aRun({ agentKey: 'cartographer', name: 'Cartographer', status: 'queued' });
    const runs = JSON.stringify([queuedMap]);
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(type: string, fn: (e: MessageEvent) => void) {
          if (type === 'runs') setTimeout(() => fn(new MessageEvent('runs', { data: runs })), 0);
        }
        close() {}
      },
    );
    await openLocalSession();

    expect((await screen.findByText(/drafts will go in/)).textContent).toBe(
      '0 of 0 drafts will go in the exported review. Nobody sees them until you share it.',
    );
    expect(screen.queryByText(/will be posted/)).toBeNull();
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: 'Diagram' }),
    );
    expect(await screen.findByText('Start the Cartographer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Regenerate map' }).title).toBe(
      'Rebuild the cached architecture map of the base commit, then map these changes on top of it',
    );
    expect(screen.queryByText(/this PR/)).toBeNull();
  });

  it('says a new draft leaves review-fox only when the review is exported', async () => {
    await openLocalSession();
    const list = await screen.findByRole('list', { name: 'Changed files' });
    await userEvent.click(within(list).getByRole('button', { name: /src\/app\.ts/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'select head lines 3-5' }));

    const box = screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' });
    const form = box.closest('form');
    if (!form) throw new Error('the comment box is not in a form');
    expect(form.textContent).toContain('Nothing leaves review-fox until you export the review.');
    expect(form.textContent).not.toMatch(/GitHub|post/i);
    expect(within(form).getByRole('button', { name: 'Add draft' })).toBeTruthy();
  });

  it('still says a stale draft won’t be exported', async () => {
    await openLocalSession({
      drafts: [aDraft({ origin: 'user', state: 'accepted', yours: true, stale: true })],
    });

    expect((await screen.findByText(/won’t be exported/)).textContent).toBe(
      'Lines changed in the refreshed snapshot, so this draft won’t be exported. Comment on the new lines instead.',
    );
  });

  it('does not ask for GitHub review threads', async () => {
    const fetchMock = await openLocalSession();
    await screen.findByText(/drafts will/);
    expect(calls(fetchMock, '/api/sessions/1/review-threads', 'GET')).toHaveLength(0);
  });

  it('says so when a refresh found no changes since the last snapshot', async () => {
    const result = {
      toHead: local.headSha,
      reanchored: 0,
      flagged: 0,
      changedFiles: [],
      rerun: [],
    };
    await openLocalSession({ refresh: { ...running, status: 'done', result } });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh snapshot' }));
    const panel = await screen.findByRole('region', { name: 'Refresh result' });
    expect(panel.textContent).toMatch(/^No changes since the last snapshot\./);
  });

  it('exports the review as Markdown to copy or download', async () => {
    await openLocalSession();
    const writeText = vi.fn(async () => {});
    // The export dialog only reads navigator.clipboard.
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const createObjectURL = vi.fn(() => 'blob:review');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: () => {} }));

    await userEvent.click(screen.getByRole('button', { name: 'Export review…' }));
    const text = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Exported review',
    });
    expect(text.value).toBe(markdown);

    await userEvent.type(text, 'Thanks!');
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(`${markdown}Thanks!`);
    expect(await screen.findByText('Copied to the clipboard')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Download .md' }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  async function openExport(writeText: () => Promise<void>) {
    await openLocalSession();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await userEvent.click(screen.getByRole('button', { name: 'Export review…' }));
    await screen.findByRole('textbox', { name: 'Exported review' });
  }

  it('clears the last copy error when a copy works', async () => {
    await openExport(
      vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('denied'))
        .mockResolvedValue(undefined),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not copy: denied');

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied to the clipboard')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the error and no Copied when a copy fails after one that worked', async () => {
    await openExport(
      vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue(new Error('denied')),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByText('Copied to the clipboard');

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not copy: denied');
    expect(screen.queryByText('Copied to the clipboard')).toBeNull();
  });
});
