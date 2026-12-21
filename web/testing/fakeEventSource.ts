import { act } from '@testing-library/react';

export class FakeEventSource {
  static readonly CLOSED = 2;
  // Tests reset it with `FakeEventSource.instances = []` before each test.
  // eslint-disable-next-line sonarjs/public-static-readonly -- reassigned by the tests' beforeEach
  static instances: FakeEventSource[] = [];
  // SessionView opens several streams (sidebar, diagram, posting): emit on all of them.
  static readonly all = {
    emit: (type: string, data: unknown) => {
      for (const es of FakeEventSource.instances) es.emit(type, data);
    },
  };
  // The stream opened `index`-th (negative counts from the newest, like Array#at); throws if
  // there is none, so a test reads `FakeEventSource.at(0).emit(…)` without a guard.
  static at(index: number): FakeEventSource {
    const es = this.instances.at(index);
    if (!es) throw new Error(`no EventSource #${index} (${this.instances.length} open)`);
    return es;
  }
  listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  closed = false;
  readyState = 1;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
  abortByBrowser() {
    this.readyState = FakeEventSource.CLOSED;
    const listeners = this.listeners.get('error') ?? [];
    act(() => {
      for (const fn of listeners) fn(new MessageEvent('error'));
    });
  }
  emit(type: string, data: unknown) {
    if (this.readyState === FakeEventSource.CLOSED) return;
    const listeners = this.listeners.get(type) ?? [];
    act(() => {
      for (const fn of listeners) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
    });
  }
}
