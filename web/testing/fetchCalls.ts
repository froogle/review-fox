type FetchCall = [url: string, init?: RequestInit | undefined];

export const callsTo = (
  fetchMock: { mock: { calls: FetchCall[] } },
  url: string | RegExp,
  method = 'POST',
): FetchCall[] =>
  fetchMock.mock.calls.filter(
    ([u, init]) =>
      (typeof url === 'string' ? u === url : url.test(u)) && (init?.method ?? 'GET') === method,
  );

export function sentJson(call: FetchCall | undefined): unknown {
  const body = call?.[1]?.body;
  if (typeof body !== 'string') throw new TypeError('expected a call with a JSON body');
  return JSON.parse(body);
}

export const sentPatches = (fetchMock: { mock: { calls: FetchCall[] } }, url: string): unknown[] =>
  callsTo(fetchMock, url, 'PATCH').map(sentJson);
