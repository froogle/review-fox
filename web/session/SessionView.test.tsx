import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { ChangedFile, ReviewThread } from '../api';
import { aChangedFile, aSession, aThread } from '../testing/builders';
import { SessionView } from './SessionView';

// Monaco doesn't run in jsdom: replace the wrapper with something that shows what it was given.
vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: {
    path: string;
    original: string;
    modified: string;
    threads: ReviewThread[];
  }) => (
    <div data-testid="diff-editor" data-path={p.path}>
      <pre aria-label="Base">{p.original}</pre>
      <pre aria-label="Head">{p.modified}</pre>
      <ul aria-label="Inline threads">
        {p.threads.map((t) => (
          <li key={t.id}>
            {t.side}:{t.line} {t.comments.map((c) => c.body).join(' / ')}
          </li>
        ))}
      </ul>
    </div>
  ),
}));

const session = aSession();
const renderSession = () =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

const file = (path: string, rest: Partial<ChangedFile>) =>
  aChangedFile({ path, additions: 0, deletions: 0, ...rest });

const files = [
  file('src/app.ts', { additions: 5, deletions: 2 }),
  file('feature.ts', { status: 'added', additions: 1 }),
  file('gone.txt', { status: 'deleted', deletions: 3 }),
  file('new/name.txt', { status: 'renamed', oldPath: 'old/name.txt' }),
  file('logo.png', { status: 'added', binary: true }),
];

const diffs: Record<string, object> = {
  'src/app.ts': {
    path: 'src/app.ts',
    oldPath: null,
    base: 'old code\n',
    head: 'new code\n',
    binary: false,
  },
  'feature.ts': {
    path: 'feature.ts',
    oldPath: null,
    base: null,
    head: 'export const x = 1;\n',
    binary: false,
  },
  'gone.txt': { path: 'gone.txt', oldPath: null, base: 'bye\n', head: null, binary: false },
  'new/name.txt': {
    path: 'new/name.txt',
    oldPath: 'old/name.txt',
    base: 'same\n',
    head: 'same\n',
    binary: false,
  },
  'logo.png': { path: 'logo.png', oldPath: null, base: null, head: null, binary: true },
};

const comment = (id: number, body: string) => ({
  id: String(id),
  author: 'alice',
  body,
  createdAt: '2026-11-27T10:00:00Z',
  url: `https://github.com/acme/widgets/pull/7#discussion_r${id}`,
});
const thread = (id: number, rest: Partial<ReviewThread>) =>
  aThread({
    id: String(id),
    nodeId: `PRRT_${id}`,
    comments: [comment(id, `c${id}`)],
    ...rest,
  });

const threads = [
  thread(10, { comments: [comment(10, 'Why?'), comment(11, 'Because')] }),
  thread(20, { side: 'LEFT', line: 1, comments: [comment(20, 'Old typo')] }),
  thread(30, { path: 'feature.ts' }),
  thread(40, { outdated: true, line: 9, comments: [comment(40, 'Was wrong here')] }),
  // On the whole file (stored at line 1): not a line of the diff, and not outdated (#23).
  thread(50, { fileLevel: true, comments: [comment(50, 'Split this file')] }),
];

function stubApi() {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/sessions/1/files') return Response.json(files);
    if (url === '/api/sessions/1/review-threads')
      return Response.json({ threads, toAnswer: [], error: null });
    const m = /^\/api\/sessions\/1\/diff\?path=(.*)$/.exec(url);
    if (m) return Response.json(diffs[decodeURIComponent(m[1] ?? '')]);
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const fileButton = async (name: string | RegExp) =>
  within(await screen.findByRole('list', { name: 'Changed files' })).getByRole('button', { name });

describe('session view', () => {
  it("links the header's # tile to the PR on GitHub, and leaves it out with no PR to link", async () => {
    stubApi();
    const url = 'https://github.com/acme/widgets/pull/7';
    const view = render(
      <SessionView
        session={aSession({ prUrl: url })}
        settings={null}
        onClosed={() => {}}
        onLeave={() => {}}
        onSession={() => {}}
      />,
    );
    const tile = screen.getByRole('link', { name: 'PR #7 on GitHub' });
    expect(tile.getAttribute('href')).toBe(url);
    expect(tile.title).toBe('Open PR #7 on GitHub (new tab)');
    view.unmount();

    renderSession();
    expect(screen.queryByRole('link', { name: /on GitHub$/ })).toBeNull();
    expect(screen.queryByText('#', { selector: '.session-mark' })).toBeNull();
    await screen.findByRole('list', { name: 'Changed files' });
  });

  it('lists changed files with their add/delete counts', async () => {
    stubApi();
    renderSession();

    const list = await screen.findByRole('list', { name: 'Changed files' });
    expect(
      screen.getByText('review-fox').closest('.brand')?.querySelector('[data-fox="face"]') ?? null,
    ).not.toBeNull();
    const items = within(list)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(items).toHaveLength(5);
    expect(items[0]).toContain('src/app.ts');
    expect(items[0]).toContain('+5');
    expect(items[0]).toContain('−2');
    expect(items[4]).toContain('binary');
  });

  it('announces each status as its word and shows it as its letter', async () => {
    stubApi();
    renderSession();

    const rows = [
      ['modified src/app.ts +5 −2', 'M', 'src/app.ts'],
      ['added feature.ts +1 −0', 'A', 'feature.ts'],
      ['deleted gone.txt +0 −3', 'D', 'gone.txt'],
      ['added logo.png binary', 'A', 'logo.png'],
      ['renamed old/name.txt → new/name.txt +0 −0', 'R', 'old/name.txt → new/name.txt'],
    ] as const;
    for (const [name, letter, title] of rows) {
      const row = await fileButton(name);
      expect(within(row).getByText(letter)).toBeTruthy();
      expect(row.title).toBe(title);
    }
    const buttons = within(screen.getByRole('list', { name: 'Changed files' })).getAllByRole(
      'button',
    );
    expect(buttons.filter((b) => b.hasAttribute('aria-label'))).toEqual([]);
  });

  it('says so when the changed files cannot be loaded', async () => {
    const fetchMock = stubApi();
    const ok = fetchMock.getMockImplementation();
    if (!ok) throw new Error('stubApi set no implementation');
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/sessions/1/files'
        ? Response.json({ error: 'Worktree is gone' }, { status: 500 })
        : ok(url),
    );
    renderSession();

    expect((await screen.findByText(/Could not load the changed files/)).textContent).toContain(
      'Worktree is gone',
    );
  });

  it('shows a base vs head diff of the file you select', async () => {
    const fetchMock = stubApi();
    renderSession();

    await userEvent.click(await fileButton(/src\/app\.ts/));

    const editor = await screen.findByTestId('diff-editor');
    expect(editor.dataset['path']).toBe('src/app.ts');
    expect(within(editor).getByLabelText('Base').textContent).toBe('old code\n');
    expect(within(editor).getByLabelText('Head').textContent).toBe('new code\n');
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/sessions/1/diff?path=${encodeURIComponent('src/app.ts')}`,
      undefined,
    );
  });

  it('diffs added files against empty and deleted files against empty', async () => {
    stubApi();
    renderSession();

    await userEvent.click(await fileButton(/feature\.ts/));
    let editor = await screen.findByTestId('diff-editor');
    expect(within(editor).getByLabelText('Base').textContent).toBe('');
    expect(within(editor).getByLabelText('Head').textContent).toBe('export const x = 1;\n');

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Changed file' }),
      'gone.txt',
    );
    editor = await screen.findByTestId('diff-editor');
    await vi.waitFor(() => expect(editor.dataset['path']).toBe('gone.txt'));
    expect(within(editor).getByLabelText('Base').textContent).toBe('bye\n');
    expect(within(editor).getByLabelText('Head').textContent).toBe('');
  });

  it('shows a rename by its new path, with the old one in its hover text and name', async () => {
    stubApi();
    renderSession();

    const row = await fileButton('renamed old/name.txt → new/name.txt +0 −0');
    expect(row.title).toBe('old/name.txt → new/name.txt');
    expect(row.querySelector('.file-path')?.textContent).not.toContain('old/');

    await userEvent.click(row);

    expect(await screen.findByText('Renamed from old/name.txt without changes.')).toBeTruthy();
  });

  it('does not open binary files in the editor', async () => {
    stubApi();
    renderSession();

    await userEvent.click(await fileButton(/logo\.png/));

    expect(await screen.findByText('Binary file not shown.')).toBeTruthy();
    expect(screen.queryByTestId('diff-editor')).toBeNull();
  });

  it("shows the file's existing GitHub review threads inline at their lines", async () => {
    stubApi();
    renderSession();

    await userEvent.click(await fileButton(/src\/app\.ts/));

    const inline = within(await screen.findByTestId('diff-editor')).getByRole('list', {
      name: 'Inline threads',
    });
    await vi.waitFor(() =>
      expect(
        within(inline)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['RIGHT:1 Why? / Because', 'LEFT:1 Old typo']),
    );
  });

  it('lists outdated threads for the file below the diff, read-only', async () => {
    stubApi();
    renderSession();

    await userEvent.click(await fileButton(/src\/app\.ts/));

    const outdated = await screen.findByRole('region', { name: 'Outdated comments' });
    expect(outdated.textContent).toContain('line 9');
    expect(outdated.textContent).toContain('alice');
    expect(outdated.textContent).toContain('Was wrong here'); // the collapsed thread's first line
    await userEvent.click(within(outdated).getByRole('button', { name: /alice/ }));
    expect(within(outdated).getByRole('link').getAttribute('href')).toBe(
      'https://github.com/acme/widgets/pull/7#discussion_r40',
    );
    expect(within(outdated).queryByRole('textbox')).toBeNull();
    expect(outdated.textContent).not.toContain('Split this file');
  });

  it('shows GitHub comments collapsed, all or hidden, and remembers the choice', async () => {
    localStorage.removeItem('review-fox.githubComments');
    stubApi();
    const first = renderSession();
    await userEvent.click(await fileButton(/src\/app\.ts/));

    const mode = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Show GitHub comments',
    });
    expect(mode.value).toBe('collapsed');
    await screen.findByRole('region', { name: 'Outdated comments' });

    await userEvent.selectOptions(mode, 'hidden');
    const inline = within(screen.getByTestId('diff-editor')).getByRole('list', {
      name: 'Inline threads',
    });
    expect(within(inline).queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('region', { name: 'Outdated comments' })).toBeNull();
    first.unmount();

    stubApi();
    renderSession();
    await userEvent.click(await fileButton(/src\/app\.ts/));
    expect(
      (
        await screen.findByRole<HTMLSelectElement>('combobox', {
          name: 'Show GitHub comments',
        })
      ).value,
    ).toBe('hidden');

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Show GitHub comments' }),
      'all',
    );
    const outdated = await screen.findByRole('region', { name: 'Outdated comments' });
    expect(
      within(outdated).getByRole('button', { name: /alice/ }).getAttribute('aria-expanded'),
    ).toBe('true');
    localStorage.removeItem('review-fox.githubComments');
  });
});
