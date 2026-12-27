const PREFIX = 'Refusing to run: ';

export function refusal(problem: string): string {
  return `${PREFIX}${problem}`;
}

export function isStartupRefusal(error: string): boolean {
  return error.startsWith(PREFIX) && !error.includes(PREFIX, PREFIX.length);
}
