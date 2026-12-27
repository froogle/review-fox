import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';

import rule from './stableComponentTypes.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const filename = 'web/ui/Example.tsx';

const lines = (...source: string[]) => source.join('\n');

tester.run('stable-component-types', rule, {
  valid: [
    {
      name: 'a module-level components map with the changing value passed through context',
      filename,
      code: lines(
        "import { createContext, useContext } from 'react';",
        "import ReactMarkdown from 'react-markdown';",
        'const Jump = createContext(undefined);',
        'function JumpCode(props) {',
        '  const jump = useContext(Jump);',
        '  return <InlineCode jump={jump} {...props} />;',
        '}',
        'const components = { code: JumpCode };',
        'export function Markdown({ text, jump }) {',
        '  return (',
        '    <Jump.Provider value={jump}>',
        '      <ReactMarkdown components={components}>{text}</ReactMarkdown>',
        '    </Jump.Provider>',
        '  );',
        '}',
      ),
    },
    {
      name: 'an imported map',
      filename,
      code: lines(
        "import { nodeTypes } from './diagramNodes';",
        'export function Diagram() {',
        '  return <Flow nodeTypes={nodeTypes} />;',
        '}',
      ),
    },
    {
      name: 'a component declared in a test callback and used there',
      filename: 'web/sessionState/example.test.tsx',
      code: lines(
        "it('renders', () => {",
        '  const Probe = makeProbe();',
        '  render(<Probe />);',
        '});',
      ),
    },
    {
      name: 'an inline map in a test callback',
      filename: 'web/sessionState/example.test.tsx',
      code: lines(
        "it('x', () => {",
        '  render(<ReactMarkdown components={{ code: X }} />);',
        '});',
      ),
    },
    {
      name: 'a type taken from props',
      filename,
      code: lines('export const Button = ({ Icon }) => <Icon />;'),
    },
    {
      name: 'a plain alias of a prop',
      filename,
      code: lines('export function Box(props) {', '  const C = props.as;', '  return <C />;', '}'),
    },
  ],
  invalid: [
    {
      name: 'the old Markdown: a components map built per jump in useMemo',
      filename,
      code: lines(
        "import { useMemo } from 'react';",
        "import ReactMarkdown from 'react-markdown';",
        'const withCode = (jump) => ({ code: (p) => <InlineCode jump={jump} {...p} /> });',
        'export function Markdown({ text, jump }) {',
        '  const comps = useMemo(() => withCode(jump), [jump]);',
        '  return <ReactMarkdown components={comps}>{text}</ReactMarkdown>;',
        '}',
      ),
      errors: [{ messageId: 'map' }],
    },
    {
      name: 'an inline components object',
      filename,
      code: lines(
        'export function Markdown({ text }) {',
        '  return <ReactMarkdown components={{ code: Code }}>{text}</ReactMarkdown>;',
        '}',
      ),
      errors: [{ messageId: 'map' }],
    },
    {
      name: 'a component type made with useMemo in a component',
      filename,
      code: lines(
        "import { useMemo } from 'react';",
        'export function List() {',
        '  const Item = useMemo(() => () => <li />, []);',
        '  return <Item />;',
        '}',
      ),
      errors: [{ messageId: 'tag' }],
    },
    {
      name: 'a component type made with useMemo in a hook',
      filename,
      code: lines(
        "import { useMemo } from 'react';",
        'export function useRows() {',
        '  const Item = useMemo(() => () => <li />, []);',
        '  return <Item />;',
        '}',
      ),
      errors: [{ messageId: 'tag' }],
    },
    {
      name: 'an inline nodeTypes object',
      filename,
      code: lines(
        'export function Diagram() {',
        '  return <Flow nodeTypes={{ box: Box }} />;',
        '}',
      ),
      errors: [{ messageId: 'map', data: { prop: 'nodeTypes' } }],
    },
    {
      name: 'a component type made with useMemo inside memo()',
      filename,
      code: lines(
        "import { memo, useMemo } from 'react';",
        'export const Row = memo(({ n }) => {',
        '  const Item = useMemo(() => () => <li>{n}</li>, [n]);',
        '  return <Item />;',
        '});',
      ),
      errors: [{ messageId: 'tag' }],
    },
    {
      name: 'a component type made with useMemo inside forwardRef()',
      filename,
      code: lines(
        "import { forwardRef, useMemo } from 'react';",
        'export const Row = forwardRef(({ n }, ref) => {',
        '  const Item = useMemo(() => () => <li ref={ref}>{n}</li>, [n]);',
        '  return <Item />;',
        '});',
      ),
      errors: [{ messageId: 'tag' }],
    },
    {
      name: 'a function declaration inside a component',
      filename,
      code: lines(
        'export function List() {',
        '  function Item() {',
        '    return <li />;',
        '  }',
        '  return <Item />;',
        '}',
      ),
      errors: [{ messageId: 'tag' }],
    },
  ],
});
