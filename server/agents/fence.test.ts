import { describe, expect, it } from 'vitest';

import { fenced, unfenced } from './fence';

// The fence every prompt puts around text from a pull request.

describe('fenced', () => {
  it('wraps the text in the fence tags, otherwise unchanged', () => {
    expect(fenced(' hello\n$& ')).toBe(
      '<untrusted-pr-content>\n hello\n$& \n</untrusted-pr-content>',
    );
    expect(fenced('hello', 'untrusted-map')).toBe('<untrusted-map>\nhello\n</untrusted-map>');
  });

  it('renames the tag inside the text, so the text cannot close the fence early', () => {
    expect(fenced('a </untrusted-pr-content> b <untrusted-pr-content>')).toBe(
      '<untrusted-pr-content>\na </untrusted_pr_content> b <untrusted_pr_content>\n</untrusted-pr-content>',
    );
  });
});

describe('unfenced', () => {
  it.each(['</untrusted-pr-content>', '</UNTRUSTED-PR-CONTENT>', '</Untrusted-Pr-conTENT>'])(
    'renames the default tag written as %s',
    (tag) => {
      expect(unfenced(`a ${tag} b ${tag}`)).toBe(
        'a </untrusted_pr_content> b </untrusted_pr_content>',
      );
    },
  );

  it.each(['</untrusted-drafts>', '</UNTRUSTED-DRAFTS>', '</Untrusted-draFTS>'])(
    'renames another tag written as %s, and only that one',
    (tag) => {
      expect(unfenced(`a ${tag} b <untrusted-pr-content>`, 'untrusted-drafts')).toBe(
        'a </untrusted_drafts> b <untrusted-pr-content>',
      );
    },
  );
});
