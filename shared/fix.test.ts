import { describe, expect, it } from 'vitest';

import { readFix } from './fix';

describe('reading a stored fix', () => {
  it.each([
    ['no fix', null],
    ['an empty fix', ''],
    ['a blank fix', '  \n'],
    ['an empty fenced block', '```\n```'],
    ['a fenced block of blank lines', '```ts\n  \n\n```'],
  ])('reads %s as none', (_name, fix) => {
    expect(readFix(fix)).toEqual({ kind: 'none' });
  });

  it('takes bare code as it is, indentation and trailing spaces included', () => {
    const fix = '  if (ready) {  \n    start();\n  }';
    expect(readFix(fix)).toEqual({ kind: 'code', code: fix });
  });

  it.each([
    [
      'a ``` fence with an info string',
      '```ts\nconst a = 1;\nconst b = 2;\n```',
      'const a = 1;\nconst b = 2;',
    ],
    ['a ~~~ fence', '~~~\nconst a = 1;\n~~~', 'const a = 1;'],
    ['one fence with blank lines around it', '\n\n```ts\nconst a = 1;\n```\n\n', 'const a = 1;'],
    ['a four-backtick fence holding a ``` line', '````md\n```\nx\n````', '```\nx'],
  ])('takes the code out of %s', (_name, fix, code) => {
    expect(readFix(fix)).toEqual({ kind: 'code', code });
  });

  it.each([
    ['two fenced blocks', '```ts\nconst a = 1;\n```\n\n```ts\nconst b = 2;\n```'],
    ['prose before a fence', 'Bind it:\n\n```ts\nconst a = 1;\n```'],
    ['a sentence', 'Compute `stdio` once, then pass it down.'],
  ])('reads %s as text', (_name, fix) => {
    expect(readFix(fix)).toEqual({ kind: 'text', text: fix });
  });

  it.each([['const x = 1;'], ['TODO: x'], ['Foo.bar()'], ['a = "```"']])(
    'reads %s as code, though it looks a little like prose or a fence',
    (fix) => {
      expect(readFix(fix)).toEqual({ kind: 'code', code: fix });
    },
  );
});
