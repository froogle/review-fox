import { describe, expect, it } from 'vitest';

import { spawnAgent } from './spawn';

describe('spawnAgent', () => {
  it('writes stdin to the child and closes it, with no limit like one argument has', async () => {
    const prompt = 'x'.repeat(200 * 1024);
    const child = spawnAgent('cat', [], { cwd: '/', env: {}, stdin: prompt });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const code = await new Promise((resolve) => child.onClose(resolve));
    expect(code).toBe(0);
    expect(out).toHaveLength(prompt.length);
    expect(out.replaceAll('x', '')).toBe('');
  });
});
