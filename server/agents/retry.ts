import { setTimeout as sleep } from 'node:timers/promises';

import { errorMessage } from '../../shared/errors';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  EventQueue,
  type Usage,
} from './runner';
import { isStartupRefusal } from './startupCheck';
import { addUsage } from './usage';

const REFUSAL_RETRY_DELAY_MS = 5000;

export type RetryWait = (signal: AbortSignal) => Promise<void>;

const waitBeforeRetry: RetryWait = (signal) =>
  sleep(REFUSAL_RETRY_DELAY_MS, undefined, { signal }).catch(() => undefined);

interface Refused {
  reason: string;
  usage: Usage | null;
}

const refusalOf = (e: AgentEvent): string | null =>
  e.type === 'status' && e.status === 'error' && e.error !== undefined && isStartupRefusal(e.error)
    ? e.error
    : null;

const retryInput = (input: AgentInput): AgentInput =>
  input.name === undefined ? input : { ...input, name: `${input.name}-retry` };

function afterRetry<T>(e: AgentEvent<T>, first: Refused): AgentEvent<T> {
  const prior = first.usage;
  if (prior && (e.type === 'usage' || e.type === 'result'))
    return { ...e, usage: addUsage(prior, e.usage) };
  if (e.type === 'status' && e.status === 'error' && e.error !== 'Cancelled')
    return { ...e, error: `${e.error} (retried once after: ${first.reason})` };
  return e;
}

export function retryStartupRefusal(
  inner: AgentRunner,
  wait: RetryWait = waitBeforeRetry,
): AgentRunner {
  const cancels = new Map<AgentHandle, () => void>();

  return {
    provider: inner.provider,
    ...(inner.modelFor && { modelFor: (spec: AgentSpec) => inner.modelFor?.(spec) ?? null }),
    start<T>(spec: AgentSpec<T>, input: AgentInput) {
      const queue = new EventQueue<AgentEvent<T>>();
      const handle: AgentHandle<T> = { events: queue };
      const cancelled = new AbortController();
      let running: AgentHandle<T> | null = null;

      const firstRun = async (): Promise<Refused | null> => {
        running = inner.start(spec, input);
        let usage: Usage | null = null;
        for await (const e of running.events) {
          const reason = refusalOf(e);
          if (reason !== null) {
            running = null;
            return { reason, usage };
          }
          if (e.type === 'usage') usage = e.usage;
          queue.push(e);
        }
        return null;
      };

      const secondRun = async (first: Refused) => {
        running = inner.start(spec, retryInput(input));
        for await (const e of running.events) queue.push(afterRetry(e, first));
      };

      const run = async () => {
        try {
          const first = await firstRun();
          if (!first) return;
          await wait(cancelled.signal);
          if (cancelled.signal.aborted) return;
          queue.push({ type: 'retried', reason: first.reason });
          await secondRun(first);
        } catch (e) {
          queue.push({ type: 'status', status: 'error', error: errorMessage(e) });
        } finally {
          queue.end();
          cancels.delete(handle);
        }
      };

      cancels.set(handle, () => {
        if (running) {
          inner.cancel(running);
          return;
        }
        cancelled.abort();
        cancels.delete(handle);
        queue.push({ type: 'status', status: 'error', error: 'Cancelled' });
        queue.end();
      });

      void run();
      return handle;
    },
    cancel(handle) {
      cancels.get(handle)?.();
    },
  };
}
