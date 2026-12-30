import { createContext, type JSX, type ReactNode, useContext } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  rb: 'ruby',
  rake: 'ruby',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  sh: 'bash',
  bash: 'bash',
  sql: 'sql',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  html: 'xml',
  xml: 'xml',
  erb: 'erb',
  lua: 'lua',
  r: 'r',
  pl: 'perl',
};

// highlight.js language for a file path, by extension; undefined when unknown.
export const languageOf = (file: string): string | undefined =>
  LANGUAGES[file.slice(file.lastIndexOf('.') + 1).toLowerCase()];

type MdNode = { type: string; lang?: string | null; children?: MdNode[] };

// Fenced code without a language gets `language` (e.g. the commented file's).
const defaultLanguage = (language: string | undefined) => {
  const transform = (tree: MdNode) => {
    if (language !== undefined) setLanguage(tree, language);
  };
  return () => transform;
};

function setLanguage(n: MdNode, language: string) {
  if (n.type === 'code' && (n.lang ?? '') === '') n.lang = language;
  const children = n.children ?? [];
  for (const c of children) setLanguage(c, language);
}

type MdText = MdNode & { value?: string; data?: unknown };

// A file reference in prose: `STYLE.md`, `app/models/x.rb`, `app/x.rb:17-20`.
const EXTS = [...Object.keys(LANGUAGES), 'txt', 'toml', 'lock', 'env'].join('|');
// eslint-disable-next-line security/detect-non-literal-regexp -- built from the constant extension list above
const FILE_REF = new RegExp(
  String.raw`(?<![\w/.-])((?:[\w-]+/)*[\w-][\w.-]*\.(?:${EXTS})(?::\d+(?:[-–]\d+)?)?)(?![\w/-])`,
  'g',
);
// eslint-disable-next-line security/detect-unsafe-regex -- tested against one inline code span; each repetition ends at a `/`
const PATH_LINE = /^((?:[\w.-]+\/)*[\w.-]+\.\w+):(\d+)(?:[-–]\d+)?$/;

// Bare file references in prose become inline code (class "ref"), so they stand out from the text.
function markFileRefs(n: MdText) {
  if (!n.children || n.type === 'link' || n.type === 'linkReference') return;
  n.children = (n.children as MdText[]).flatMap((c): MdText[] => {
    if (c.type !== 'text' || c.value === undefined || c.value === '') {
      markFileRefs(c);
      return [c];
    }
    const parts = c.value.split(FILE_REF);
    if (parts.length === 1) return [c];
    return parts.flatMap((p, i): MdText[] => {
      if (p === '') return [];
      return i % 2 === 1
        ? [{ type: 'inlineCode', value: p, data: { hProperties: { className: ['ref'] } } }]
        : [{ type: 'text', value: p }];
    });
  });
}
const fileRefs = () => markFileRefs;

// Break opportunities after separators, so `Foo::Bar#baz_qux` wraps within the line.
const breakable = (s: string) =>
  s.split(/(?<=::|[#./_(,])/).flatMap((part, i) => (i === 0 ? part : [<wbr key={i} />, part]));

export interface MarkdownJump {
  canJump: (file: string) => boolean;
  jumpTo: (file: string, line: number) => void;
  isShowing?: (file: string, line: number) => boolean; // clicked again, the link closes the code
  close?: () => void;
  resolve?: (text: string) => { file: string; line: number } | undefined; // inline code that isn't path:line
}

// Set inside a Markdown link, where code stays plain: a link can't hold another link.
const InsideLink = createContext(false);

const Jump = createContext<MarkdownJump | undefined>(undefined);

function InlineCode({ text, className }: { text: string; className?: string | undefined }) {
  const insideLink = useContext(InsideLink);
  const jump = useContext(Jump);
  const code = <code className={className}>{breakable(text)}</code>;
  const [, path, lineText] = PATH_LINE.exec(text) ?? [];
  const target =
    path === undefined || lineText === undefined
      ? jump?.resolve?.(text)
      : { file: path, line: Number(lineText) };
  if (insideLink || target === undefined || !jump?.canJump(target.file)) return code;
  return (
    <FileLink {...target} jump={jump}>
      {code}
    </FileLink>
  );
}

// A link, not a <button>: a browser lays a button out as one block, which can't wrap with the
// text around it (#5). Enter clicks a link; Space is added here, on release as on a button, so
// holding it doesn't repeat.
function FileLink({
  file,
  line,
  jump,
  children,
}: {
  file: string;
  line: number;
  jump: MarkdownJump;
  children: ReactNode;
}) {
  const open = jump.isShowing?.(file, line) ?? false;
  return (
    <a
      href="#"
      role="button"
      className="ref-link"
      aria-expanded={jump.isShowing ? open : undefined}
      title={open ? 'Close code' : 'Open in code view'}
      onClick={(e) => {
        e.preventDefault();
        if (open && jump.close) jump.close();
        else jump.jumpTo(file, line);
      }}
      onKeyDown={(e) => {
        if (e.key === ' ') e.preventDefault(); // no page scroll
      }}
      onKeyUp={(e) => {
        if (e.key === ' ') e.currentTarget.click();
      }}
    >
      {children}
    </a>
  );
}

const safeUrl = (url: string) => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme === undefined || scheme === 'http' || scheme === 'https' ? url : '';
};

const absoluteUrl = (url: string) => (/^https?:\/\//i.test(url) ? url : '');

const isInlineCode = (children: ReactNode, className: string | undefined): children is string =>
  typeof children === 'string' && !children.includes('\n') && !className?.includes('language-');

const components: Components = {
  a: ({ href, children }) =>
    href === undefined || href === '' ? (
      <span>{children}</span>
    ) : (
      <a href={href} target="_blank" rel="noopener noreferrer">
        <InsideLink value>{children}</InsideLink>
      </a>
    ),
  img: ({ alt }) => (
    <span className="md-image">
      {alt === undefined || alt === '' ? '[image]' : `[image: ${alt}]`}
    </span>
  ),
  code: ({ children, className }) =>
    isInlineCode(children, className) ? (
      <InlineCode text={children} className={className} />
    ) : (
      <code className={className}>{children}</code>
    ),
};

const INLINE = ['code', 'strong', 'em', 'del', 'a', 'span'];

// `inline` keeps only inline formatting (for titles) and renders in a <span>.
export function Markdown({
  children,
  language,
  className,
  inline,
  jump,
  absoluteLinksOnly = false,
}: {
  children: string;
  language?: string | undefined;
  className?: string | undefined;
  inline?: boolean;
  jump?: MarkdownJump | undefined;
  absoluteLinksOnly?: boolean;
}): JSX.Element {
  const urlTransform = absoluteLinksOnly ? absoluteUrl : safeUrl;
  if (inline) {
    return (
      <Jump value={jump}>
        <span className="markdown-inline">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            urlTransform={urlTransform}
            components={components}
            allowedElements={INLINE}
            unwrapDisallowed
            skipHtml
          >
            {children}
          </ReactMarkdown>
        </span>
      </Jump>
    );
  }
  return (
    <Jump value={jump}>
      <div className={className === undefined ? 'markdown' : `markdown ${className}`}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkBreaks, fileRefs, defaultLanguage(language)]}
          rehypePlugins={[[rehypeHighlight, { detect: false }]]}
          urlTransform={urlTransform}
          components={components}
          skipHtml
        >
          {children}
        </ReactMarkdown>
      </div>
    </Jump>
  );
}
