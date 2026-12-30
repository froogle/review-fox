import type { AgentInput, AgentRunner, AgentSpec } from './runner';

export class AgentRunError extends Error {}

export async function runOnce<T>(
  runner: AgentRunner,
  spec: AgentSpec<T>,
  input: AgentInput,
  { signal, onStatus }: { signal: AbortSignal; onStatus?: (status: 'queued' | 'working') => void },
): Promise<T> {
  if (signal.aborted) throw new AgentRunError('Cancelled');
  const handle = runner.start(spec, input);
  const cancel = () => runner.cancel(handle);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    let result: { output: T } | undefined;
    for await (const e of handle.events) {
      if (e.type === 'result') result = { output: e.output };
      if (e.type !== 'status') continue;
      if (e.status === 'error') throw new AgentRunError(e.error ?? 'Failed');
      if (e.status !== 'done') onStatus?.(e.status);
    }
    if (!result) throw new AgentRunError('The agent finished without a result');
    return result.output;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
