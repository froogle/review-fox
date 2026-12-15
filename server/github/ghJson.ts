import { errorMessage } from '../../shared/errors';
import { failedOutput } from '../infra/exec';
import { isJsonObject, type JsonObject, tryParseJsonObject } from '../infra/json';

// One GraphQL request; resolves to its `data`.
export type GraphQl = (query: string, variables: JsonObject) => Promise<JsonObject>;

// gh's JSON output is checked field by field: a missing or mistyped field is an error.
export function ghObject(value: unknown): JsonObject {
  if (!isJsonObject(value)) throw new TypeError('Unexpected output from gh: expected an object');
  return value;
}
// The object at o.k1.k2…
export function ghPath(o: JsonObject, ...keys: string[]): JsonObject {
  return keys.reduce((value, key) => ghObject(value[key]), o);
}
export function ghArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError('Unexpected output from gh: expected an array');
  return value;
}
export function ghString(o: JsonObject, key: string): string {
  const value = o[key];
  if (typeof value !== 'string')
    throw new TypeError(`Unexpected output from gh: ${key} is not text`);
  return value;
}
export function ghNumber(o: JsonObject, key: string): number {
  const value = o[key];
  if (typeof value !== 'number')
    throw new TypeError(`Unexpected output from gh: ${key} is not a number`);
  return value;
}
export function ghNullableNumber(o: JsonObject, key: string): number | null {
  return o[key] === null ? null : ghNumber(o, key);
}

export function ghBoolean(o: JsonObject, key: string): boolean {
  const value = o[key];
  if (typeof value !== 'boolean')
    throw new TypeError(`Unexpected output from gh: ${key} is not true or false`);
  return value;
}

// GitHub's error response, which `gh api` prints to stdout when a request fails: its message,
// then each of errors[] (text, or an object's message). null when stdout holds no such body.
function githubErrorDetail(e: unknown): string | null {
  const body = tryParseJsonObject(failedOutput(e).stdout);
  if (body === undefined) return null; // not GitHub's JSON: gh's stderr says what went wrong
  const errors = (Array.isArray(body['errors']) ? body['errors'] : []).map((x: unknown) => {
    if (typeof x === 'string') return x;
    return isJsonObject(x) && typeof x['message'] === 'string' ? x['message'] : JSON.stringify(x);
  });
  const message = body['message'];
  // A GraphQL error body has only errors[]; a REST one has a message and maybe errors[].
  if (typeof message !== 'string') return errors.length === 0 ? null : errors.join('; ');
  return errors.length === 0 ? message : `${message}: ${errors.join('; ')}`;
}

// What a failed gh call says: GitHub's error from stdout, else gh's stderr, else the error.
export function ghErrorText(e: unknown): string {
  const detail = githubErrorDetail(e);
  if (detail !== null) return detail;
  const stderr = failedOutput(e).stderr.trim();
  return stderr === '' ? errorMessage(e) : stderr;
}
