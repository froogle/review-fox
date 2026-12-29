import { render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Markdown } from './Markdown';

const md = (text: string) => render(<Markdown>{text}</Markdown>).container;

describe('Markdown', () => {
  it('renders bold, inline code, paragraphs and lists', () => {
    const c = md('**Bold** and `code`\n\nSecond para\n\n- one\n- two');
    expect(c.querySelector('strong')?.textContent).toBe('Bold');
    expect(c.querySelector('code')?.textContent).toBe('code');
    expect(c.querySelectorAll('p')).toHaveLength(2);
    expect(c.querySelectorAll('li')).toHaveLength(2);
    expect(c.textContent).not.toContain('**');
  });

  it('keeps single line breaks', () => {
    expect(md('line one\nline two').querySelector('br')).not.toBeNull();
  });

  it('highlights fenced code, using the fallback language when the fence has none', () => {
    const c = render(<Markdown language="ruby">{'```\ndef x; end\n```'}</Markdown>).container;
    expect(c.querySelector(':scope pre code')?.className).toContain('language-ruby');
    expect(c.querySelector(':scope pre code .hljs-keyword')?.textContent).toBe('def');
  });

  it('renders inline Markdown (titles) without block elements', () => {
    const c = render(
      <Markdown inline>{'Unused `require` in **lib**\n\n# not a heading'}</Markdown>,
    ).container;
    expect(c.querySelector('code')?.textContent).toBe('require');
    expect(c.querySelector('strong')?.textContent).toBe('lib');
    expect(c.querySelector('p, h1, div')).toBeNull();
  });

  it('lets long inline code wrap at its separators instead of jumping to a new line', () => {
    const c = md('with `Shipco::BaseEventProcessingService#find_parcel_submission` here');
    const code = c.querySelector('code');
    if (!code) throw new Error('no inline code');
    expect(code.textContent).toBe('Shipco::BaseEventProcessingService#find_parcel_submission');
    expect(code.querySelectorAll('wbr').length).toBeGreaterThanOrEqual(2);
  });

  it('marks bare file references in prose as code', () => {
    const c = md('STYLE.md says so, and see app/models/x.rb:17-20 too. Not e.g. this.');
    expect([...c.querySelectorAll('code.ref')].map((e) => e.textContent)).toEqual([
      'STYLE.md',
      'app/models/x.rb:17-20',
    ]);
  });

  it('turns path:line references into jump links when the file is in the PR', () => {
    const jumps: [string, number][] = [];
    const jump = {
      canJump: (f: string) => f === 'app/x.rb',
      jumpTo: (f: string, l: number) => {
        jumps.push([f, l]);
      },
    };
    const c = render(
      <Markdown jump={jump}>{'See `app/x.rb:17` and db/schema.rb:5980.'}</Markdown>,
    ).container;
    const buttons = within(c).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['app/x.rb:17']);
    const [button] = buttons;
    if (!button) throw new Error('no jump link');
    button.click();
    expect(jumps).toEqual([['app/x.rb', 17]]);
  });

  it.each([false, true])(
    'keeps a jump link’s element when re-rendered with a new jump (inline: %s)',
    (inline) => {
      const first = { canJump: () => true, jumpTo: vi.fn() };
      const second = { canJump: () => true, jumpTo: vi.fn() };
      const { container, rerender } = render(
        <Markdown inline={inline} jump={first}>
          {'See `src/app.ts:70`.'}
        </Markdown>,
      );
      const before = within(container).getByRole('button', { name: 'src/app.ts:70' });

      rerender(
        <Markdown inline={inline} jump={second}>
          {'See `src/app.ts:70`.'}
        </Markdown>,
      );

      const after = within(container).getByRole('button', { name: 'src/app.ts:70' });
      expect(after).toBe(before);
      expect(before.isConnected).toBe(true);
      before.click();
      expect(second.jumpTo).toHaveBeenCalledWith('src/app.ts', 70);
      expect(first.jumpTo).not.toHaveBeenCalled();
    },
  );

  it('turns plain code into a jump link once a re-render makes its file jumpable', () => {
    const text = 'See src/app.ts:70.';
    const { container, rerender } = render(<Markdown>{text}</Markdown>);
    expect(within(container).getByText('src/app.ts:70').tagName).toBe('CODE');
    expect(within(container).queryByRole('button')).toBeNull();

    rerender(<Markdown jump={{ canJump: () => false, jumpTo: vi.fn() }}>{text}</Markdown>);
    expect(within(container).queryByRole('button')).toBeNull();

    const jumpTo = vi.fn();
    rerender(<Markdown jump={{ canJump: () => true, jumpTo }}>{text}</Markdown>);
    within(container).getByRole('button', { name: 'src/app.ts:70' }).click();
    expect(jumpTo).toHaveBeenCalledWith('src/app.ts', 70);
  });

  it('keeps a path:line reference inside a link as plain code in that link', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const jump = { canJump: () => true, jumpTo: vi.fn() };
    const c = render(
      <Markdown jump={jump}>{'See [the `app/x.rb:17` line](https://example.com/x).'}</Markdown>,
    ).container;
    const link = within(c).getByRole('link', { name: 'the app/x.rb:17 line' });
    expect(within(link).queryByRole('button')).toBeNull();
    expect(link.getAttribute('href')).toBe('https://example.com/x');
    expect(logged).not.toHaveBeenCalled(); // React reports a link in a link
    logged.mockRestore();
  });

  it('does not render raw HTML from untrusted content', () => {
    const c = md('hi <script>alert(1)</script> <img src=x onerror="alert(1)"> <b>x</b>');
    expect(c.querySelector('script')).toBeNull();
    expect(c.querySelector('img')).toBeNull();
    expect(c.querySelector('b')).toBeNull();
  });

  it('does not load images', () => {
    const c = md('![tracker](https://evil.example/p.png)');
    expect(c.querySelector('img')).toBeNull();
    expect(c.textContent).toContain('tracker');
  });

  it('opens http(s) and relative links in a new tab without an opener, and leaves other schemes dead', () => {
    const c = md(
      '[ok](https://example.com) [bad](javascript:alert(1)) [data](data:text/html,x) [rel](/x)',
    );
    const links = [...c.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com', '/x']);
    for (const a of links) {
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
      expect(a.getAttribute('target')).toBe('_blank');
    }
    expect(c.textContent).toContain('bad');
    expect(c.textContent).toContain('data');
  });

  const HOSTILE_LINKS: [label: string, url: string][] = [
    ['root', '/account/logout'],
    ['parent', '../x'],
    ['path', 'x/y'],
    ['query', '?q'],
    ['frag', '#frag'],
    ['protocol', '//evil.com'],
    ['backslash', '/\\evil.com'],
    ['script', 'javascript:x'],
    ['mixedscript', 'JaVaScRiPt:x'],
    ['padded', '< javascript:x>'],
    ['tabbed', '<\tjavascript:x>'],
  ];
  const LIVE_LINKS: [label: string, url: string][] = [
    ['secure', 'https://e.com'],
    ['plain', 'HTTP://e.com/x'],
    ['mixed', 'hTtPs://e.com/y'],
  ];
  const linkText = [...LIVE_LINKS, ...HOSTILE_LINKS]
    .map(([label, url]) => `[${label}](${url})`)
    .join(' ');

  it.each([false, true])(
    'with absoluteLinksOnly keeps only absolute http(s) links live and shows the rest as text (inline: %s)',
    (inline) => {
      const c = render(
        <Markdown inline={inline} absoluteLinksOnly>
          {linkText}
        </Markdown>,
      ).container;

      const links = [...c.querySelectorAll('a')];
      expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toStrictEqual([
        ['secure', 'https://e.com'],
        ['plain', 'HTTP://e.com/x'],
        ['mixed', 'hTtPs://e.com/y'],
      ]);
      for (const a of links) {
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
        expect(a.getAttribute('target')).toBe('_blank');
      }
      for (const [label] of HOSTILE_LINKS) expect(c.textContent).toContain(label);
    },
  );

  it.each([false, true])(
    'without absoluteLinksOnly keeps relative links live, as review-fox’s own screens do (inline: %s)',
    (inline) => {
      const c = render(
        <Markdown inline={inline}>{'[root](/account/logout) [frag](#frag) [query](?q)'}</Markdown>,
      ).container;

      expect([...c.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toStrictEqual([
        '/account/logout',
        '#frag',
        '?q',
      ]);
    },
  );
});
