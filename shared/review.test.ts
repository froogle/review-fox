import { describe, expect, it } from 'vitest';

import { reviewBody } from './review';

const outside =
  '[`a.ts:3`](https://github.com/o/r/blob/abc/a.ts#L3)\nFirst\n\n[`b.ts:9`](https://github.com/o/r/blob/abc/b.ts#L9)\nSecond';
const header = '**Comments outside the diff**';

describe('the posted review body', () => {
  it('is empty when there is no summary and no comment outside the diff', () => {
    expect(reviewBody('', '')).toBe('');
  });

  it('is the summary alone when nothing is outside the diff', () => {
    expect(reviewBody('Looks good.\n\nOne nit.', '')).toBe('Looks good.\n\nOne nit.');
  });

  it('is the header and the comments when there is no summary', () => {
    expect(reviewBody('', outside)).toBe(`${header}\n\n${outside}`);
  });

  it('puts the comments under the summary after a blank line', () => {
    expect(reviewBody('Looks good.', outside)).toBe(`Looks good.\n\n${header}\n\n${outside}`);
  });

  it('starts with the header when the summary is only whitespace', () => {
    expect(reviewBody('  \n\t', outside)).toBe(`${header}\n\n${outside}`);
  });
});
