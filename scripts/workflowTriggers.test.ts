import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const workflows = fileURLToPath(new URL('../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));

function mentionsPullRequestTarget(text: string): boolean {
  return text.includes('pull_request_target');
}

const oldGuardTrigger =
  'on:\n  pull_request_target:\n    types: [opened, synchronize, reopened, edited]\n';

describe('workflow triggers', () => {
  it('spots the pull_request_target trigger the contract guard used to have', () => {
    expect(mentionsPullRequestTarget(oldGuardTrigger)).toBe(true);
  });

  it('finds the workflow files', () => {
    expect(files).not.toEqual([]);
  });

  it.each(files)('%s does not mention pull_request_target', (name) => {
    const text = readFileSync(`${workflows}${name}`, 'utf8');

    expect(
      mentionsPullRequestTarget(text),
      `${name} mentions pull_request_target. As a trigger, GitHub blocks it on public repositories by default, so the workflow would never start; use pull_request.`,
    ).toBe(false);
  });
});
