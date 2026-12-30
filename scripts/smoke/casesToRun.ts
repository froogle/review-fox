interface SmokeCase {
  name: string;
  resize?: boolean;
}

export function casesToRun<T extends SmokeCase>(
  cases: T[],
  { SMOKE_ONLY = '', SMOKE_PART = '1/1' }: Record<string, string | undefined>,
): T[] {
  const [part = 0, parts = 0] = SMOKE_PART.split('/').map(Number);
  const partExists = part >= 1 && part <= parts;
  if (!partExists) throw new Error(`SMOKE_PART is "part/parts", such as 2/6, not "${SMOKE_PART}"`);
  const chosen = casesWithTheirResizes(cases)
    .filter((group) => group.some((c) => c.name.includes(SMOKE_ONLY)))
    .filter((_, i) => i % parts === part - 1)
    .flat();
  if (chosen.length === 0)
    throw new Error(`no case to run for SMOKE_ONLY="${SMOKE_ONLY}" SMOKE_PART=${SMOKE_PART}`);
  return chosen;
}

function casesWithTheirResizes<T extends SmokeCase>(cases: T[]): T[][] {
  const groups: T[][] = [];
  for (const c of cases) {
    const pageBefore = groups.at(-1);
    if (pageBefore && c.resize) pageBefore.push(c);
    else groups.push([c]);
  }
  return groups;
}
