import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRun } from '../api';
import { aDraftsApi, aRebase, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionProviders } from '../testing/sessionProviders';
import { AgentSidebar } from './AgentSidebar';

const run = aRun({ id: 5, inputTokens: 10, outputTokens: 1 });
const renderSidebar = () =>
  render(<AgentSidebar session={aSession()} drafts={aDraftsApi()} rebase={aRebase()} />, {
    wrapper: SessionProviders,
  });

const stored = [
  { seq: 1, entry: { kind: 'text', text: 'Checking the login handler.' } },
  {
    seq: 2,
    entry: { kind: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/work/pr-1/auth.js' } },
  },
  {
    seq: 3,
    entry: {
      kind: 'tool_result',
      toolUseId: 't1',
      isError: false,
      content: 'const q = "SELECT " + name;',
    },
  },
];

let fetchMock: ReturnType<typeof vi.fn>;
let transcriptAnswer: () => Promise<Response>;
let rerun: () => Promise<Response>;

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  transcriptAnswer = async () => Response.json(stored);
  rerun = async () =>
    Response.json({ ...run, id: 6, status: 'queued', extraInstructions: 'Check sessions.' });
  fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/sessions/1/runs/5/transcript') return transcriptAnswer();
    if (url === '/api/sessions/1/runs/6/transcript') return Response.json([]);
    if (url === '/api/sessions/1/agents/security/run') return rerun();
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
});

async function openDetail(r: AgentRun = run) {
  renderSidebar();
  const es = FakeEventSource.at(0);
  es.emit('runs', [r]);
  await userEvent.click(screen.getByRole('article', { name: 'Security' }));
  return { es, detail: screen.getByRole('region', { name: 'Security details' }) };
}

const transcript = () => screen.getByRole('list', { name: 'Transcript' });

describe('agent transcript', () => {
  it('shows the stored transcript readably in a collapsible section, then appends live entries', async () => {
    const { es, detail } = await openDetail();
    const toggle = within(detail).getByText(/^Transcript/);
    expect(toggle.closest('details')).toBeTruthy();
    await userEvent.click(toggle);

    await vi.waitFor(() =>
      expect(transcript().textContent).toContain('Checking the login handler.'),
    );
    const items = within(transcript()).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Checking the login handler.'),
      expect.stringMatching(/Read.*\/work\/pr-1\/auth\.js/),
      expect.stringContaining('const q = "SELECT " + name;'),
    ]);
    expect(transcript().textContent).not.toContain('file_path');

    // Live entries for this run are appended; one already in the stored copy isn't repeated.
    es.emit('transcript', { runId: 5, agentKey: 'security', ...stored[2] });
    es.emit('transcript', {
      runId: 5,
      agentKey: 'security',
      seq: 4,
      entry: {
        kind: 'denied',
        toolUseId: 't2',
        toolName: 'Bash',
        message: 'Permission to use Bash has been denied.',
      },
    });
    es.emit('transcript', {
      runId: 9,
      agentKey: 'cartographer',
      seq: 1,
      entry: { kind: 'text', text: 'Other agent' },
    });
    const after = within(transcript()).getAllByRole('listitem');
    expect(after).toHaveLength(4);
    const denied = after[3];
    if (!denied) throw new Error('no denied entry');
    expect(denied.textContent).toMatch(/Denied.*Bash.*Permission to use Bash has been denied\./);
    expect(denied.className).toMatch(/status-blocker/);
  });

  it('marks where a retried run begins, between the two runs’ entries', async () => {
    transcriptAnswer = async () =>
      Response.json([
        { seq: 1, entry: { kind: 'text', text: 'First run.' } },
        { seq: 2, entry: { kind: 'retried', reason: 'Refusing to run: unexpected tools: x' } },
        { seq: 3, entry: { kind: 'text', text: 'Second run.' } },
      ]);
    const { detail } = await openDetail();
    await userEvent.click(within(detail).getByText(/^Transcript/));

    await vi.waitFor(() => expect(transcript().textContent).toContain('Second run.'));
    expect(
      within(transcript())
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['First run.', 'Retried after: Refusing to run: unexpected tools: x', 'Second run.']);
  });
});

describe('agent transcript after the stream drops', () => {
  const entry = (seq: number) => ({ seq, entry: { kind: 'text', text: `Entry ${seq}.` } });
  const transcriptGets = () =>
    fetchMock.mock.calls.filter(([url]) => url === '/api/sessions/1/runs/5/transcript').length;
  const shown = () =>
    within(transcript())
      .getAllByRole('listitem')
      .map((li) => li.textContent);

  const browserReconnects = (es: FakeEventSource) => {
    es.readyState = 0;
    es.emit('error', null);
    expect(transcriptGets()).toBe(1);
    es.readyState = 1;
    es.emit('runs', [run]);
  };
  async function openTranscript() {
    transcriptAnswer = async () => Response.json([entry(1), entry(2)]);
    const { es, detail } = await openDetail();
    await userEvent.click(within(detail).getByText(/^Transcript/));
    await vi.waitFor(() => expect(shown()).toEqual(['Entry 1.', 'Entry 2.']));
    return es;
  }

  it('an open transcript catches up on entries sent while the stream was down', async () => {
    const es = await openTranscript();
    es.emit('transcript', { runId: 5, agentKey: 'security', ...entry(3) });
    transcriptAnswer = async () => Response.json([entry(1), entry(2), entry(3), entry(4)]);
    expect(transcriptGets()).toBe(1);

    browserReconnects(es);

    await vi.waitFor(() =>
      expect(shown()).toEqual(['Entry 1.', 'Entry 2.', 'Entry 3.', 'Entry 4.']),
    );
    expect(transcriptGets()).toBe(2);
  });

  it('keeps the live entries and says so when the catch-up fails', async () => {
    const es = await openTranscript();
    es.emit('transcript', { runId: 5, agentKey: 'security', ...entry(3) });
    transcriptAnswer = async () => Response.json({ error: 'Database locked' }, { status: 500 });

    browserReconnects(es);

    const detail = screen.getByRole('region', { name: 'Security details' });
    expect((await within(detail).findByRole('alert')).textContent).toMatch(
      /Could not load the transcript/,
    );
    expect(shown()).toContain('Entry 3.');
  });
});

describe('agent detail content', () => {
  const done = {
    ...run,
    id: 6,
    status: 'done' as const,
    verdict: 'clean' as const,
    finishedAt: run.startedAt,
  };

  it('says so when a finished run has no stored transcript', async () => {
    const { detail } = await openDetail(done);
    expect(await within(detail).findByText('No transcript stored for this run.')).toBeTruthy();
    expect(detail.querySelector('details')).toBeNull();
  });

  it('shows a suggested fix only for a finding whose fix is not blank', async () => {
    const finding = (id: number, title: string, suggestedFix: string) => ({
      id,
      severity: 'minor' as const,
      file: 'auth.js',
      line: id,
      endLine: null,
      title,
      body: 'Body.',
      suggestedFix,
    });
    const { detail } = await openDetail({
      ...done,
      findings: [finding(1, 'Blank', ' '.repeat(3)), finding(2, 'Fixed', 'fixed()')],
    });
    const fixIn = (title: string) =>
      within(
        within(detail).getByRole('heading', { name: title }).closest('article') ?? detail,
      ).queryByRole('figure', { name: 'Suggested fix' });
    expect(fixIn('Fixed')).not.toBeNull();
    expect(fixIn('Blank')).toBeNull();
  });

  it('renders the summary as Markdown', async () => {
    const { detail } = await openDetail({
      ...done,
      summary: 'All fine.\n\n- **Lookup:** one query.\n- **Badge:** uses `providers`.',
    });
    const items = within(detail)
      .getAllByRole('listitem')
      .filter((li) => li.closest('.agent-summary'));
    expect(items.map((li) => li.textContent)).toEqual([
      'Lookup: one query.',
      'Badge: uses providers.',
    ]);
    expect(detail.textContent).not.toContain('**');
  });
});

describe('re-run with extra instructions', () => {
  it('posts the instructions, disables the button while pending, and shows them on the new run', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = rerun;
    rerun = async () => {
      await gate;
      return original();
    };
    const { es, detail } = await openDetail({
      ...run,
      status: 'done',
      verdict: 'clean',
      finishedAt: run.startedAt,
    });

    await userEvent.type(
      within(detail).getByRole('textbox', { name: 'Extra instructions' }),
      'Check sessions.',
    );
    const button = within(detail).getByRole<HTMLButtonElement>('button', { name: /Re-run/ });
    await userEvent.click(button);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/agents/security/run',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ extraInstructions: 'Check sessions.' }),
      }),
    );
    expect(button.disabled).toBe(true);
    release();
    await vi.waitFor(() =>
      expect(
        within(detail).getByRole<HTMLTextAreaElement>('textbox', { name: 'Extra instructions' })
          .value,
      ).toBe(''),
    );

    es.emit('run', { ...run, id: 6, status: 'working', extraInstructions: 'Check sessions.' });
    const now = screen.getByRole('region', { name: 'Security details' });
    expect(now.textContent).toContain('Check sessions.');
    // Can't re-run while the agent is running.
    expect(within(now).getByRole<HTMLButtonElement>('button', { name: /Re-run/ }).disabled).toBe(
      true,
    );
  });

  it('submits with Ctrl+Enter', async () => {
    const { detail } = await openDetail({
      ...run,
      status: 'done',
      verdict: 'clean',
      finishedAt: run.startedAt,
    });
    await userEvent.type(
      within(detail).getByRole('textbox', { name: 'Extra instructions' }),
      'Check sessions.{Control>}{Enter}{/Control}',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/agents/security/run',
      expect.objectContaining({
        body: JSON.stringify({ extraInstructions: 'Check sessions.' }),
      }),
    );
  });

  it('keeps the instructions and says what failed when the re-run cannot start', async () => {
    rerun = async () => Response.json({ error: 'Security is already running' }, { status: 409 });
    const { detail } = await openDetail({ ...run, status: 'error', error: 'Boom' });
    await userEvent.type(
      within(detail).getByRole('textbox', { name: 'Extra instructions' }),
      'Again.',
    );
    await userEvent.click(within(detail).getByRole('button', { name: /Re-run/ }));
    expect((await within(detail).findByRole('alert')).textContent).toMatch(
      /Re-run failed: Security is already running/,
    );
    expect(
      within(detail).getByRole<HTMLTextAreaElement>('textbox', { name: 'Extra instructions' })
        .value,
    ).toBe('Again.');
  });
});
