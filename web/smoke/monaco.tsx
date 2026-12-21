// Harness page for scripts/smoke/monaco.mjs: the real DiffEditor and CodeEditor on fixed Ruby and
// TypeScript files, so a headless browser can check syntax colours and diff tinting in a build.
// `window.smokeSwitch()` swaps both editors to the other file, remounting them by key as CodePane
// does, so the smoke run can check that switching files logs nothing.
import '../styles/index.css';
import '../styles/themes.css';

import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { CodeEditor, DiffEditor, type EditorProps } from '../code/DiffEditor';
import { useThreadDisplay } from '../code/threadDisplay';
import { ReviewFocusProvider } from '../sessionState/reviewFocus';
import { aReviewFocus } from '../testing/builders';

// Ruby, so `#{…}` is Ruby interpolation: plain strings, not template literals.
const original =
  '# Says hello\nclass Greeter\n  def greet(name)\n    puts "Hello, #{name}"\n  end\nend\n';
const longComment = 'a comment long enough to wrap '.repeat(8).trim();
const modified = [
  '# Says hello\nclass Greeter\n  def greet(name, loud: false)\n    msg = "Hello, #{name}"',
  `    # ${longComment}`,
  '    puts loud ? msg.upcase : msg\n  end\nend\n',
].join('\n');
const code = `// Adds numbers\nexport function add(a: number, b: number): number {\n  return a + b; // 42\n}\n// ${longComment}\nadd(1, 2);\n`;
const noop = () => {
  // the harness ignores what the editors report
};
const head: Omit<EditorProps, 'path'> = {
  drafts: [],
  onSelectLines: noop,
  commenting: null,
  reveal: null,
  currentDraftId: null,
  onSelectDraft: noop,
  onGeometry: noop,
  sessionId: 1,
  fit: null,
  onFitHeight: noop,
};

const original2 = `export const a = 1;\n`;
const modified2 = `export const a = 2;\nexport const b = 3;\n`;
const code2 = `# Notes\n\nSome *markdown*.\n`;

declare global {
  interface Window {
    smokeSwitch?: () => void;
  }
}

function Harness() {
  const [n, setN] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line unicorn/no-global-object-property-assignment -- the smoke script calls window.smokeSwitch() from the headless browser
    window.smokeSwitch = () => setN((x) => x + 1);
  }, []);
  const first = n % 2 === 0;
  const display = useThreadDisplay();
  return (
    <div style={{ display: 'grid', gridTemplateRows: '83px 1fr 1fr', height: '100vh' }}>
      <header>header</header>
      <div data-smoke="diff">
        {first ? (
          <DiffEditor
            key="greeter"
            path="app/greeter.rb"
            original={original}
            modified={modified}
            threads={[]}
            threadDisplay={display}
            {...head}
          />
        ) : (
          <DiffEditor
            key="a"
            path="src/a.ts"
            original={original2}
            modified={modified2}
            threads={[]}
            threadDisplay={display}
            {...head}
          />
        )}
      </div>
      <div data-smoke="code">
        {first ? (
          <CodeEditor key="add" path="src/add.ts" content={code} {...head} />
        ) : (
          <CodeEditor key="notes" path="NOTES.md" content={code2} {...head} />
        )}
      </div>
    </div>
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(
  <ReviewFocusProvider value={aReviewFocus()}>
    <Harness />
  </ReviewFocusProvider>,
);
