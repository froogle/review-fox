import { openSmokePage, sleep } from './browser.mjs';

const MAP = 'section[aria-label^="Map around"]';

const page = await openSmokePage('commentFeed');

const state = `(() => {
  const cards = document.querySelectorAll('ul[aria-label="Comments"] > li').length;
  const fold = document.querySelector('details[aria-label$="repeats of earlier comments"]');
  const repeats = fold?.querySelectorAll('ul[aria-label="Repeated comments"] > li').length ?? 0;
  const reviewing = [...document.querySelectorAll('[role=status]')].some(
    (s) => s.textContent.trim() === 'Reviewing…',
  );
  return { cards, repeats, reviewing };
})()`;

const badge = `(() => {
  const map = document.querySelector('${MAP}');
  const button = map?.querySelector('button[aria-label*="finding"]');
  if (!button) return null;
  map.scrollIntoView({ block: 'start' });
  return button.getAttribute('aria-label');
})()`;

const parent = `(() => {
  const box = document.querySelector('.parent-box');
  const root = getComputedStyle(document.documentElement);
  const boxStyle = box ? getComputedStyle(box) : null;
  return {
    box: boxStyle && {
      background: boxStyle.backgroundColor,
      color: boxStyle.color,
      font: boxStyle.fontFamily,
    },
    bg: root.getPropertyValue('--bg').trim(),
    text: root.getPropertyValue('--text').trim(),
    scrollbar: root.scrollbarColor,
    tokens: ['--sp-1', '--radius', '--font-sans', '--font-mono']
      .filter((t) => root.getPropertyValue(t).trim() !== ''),
  };
})()`;

const spacing = `(() => {
  const views = [...document.querySelectorAll('.review-fox-view')];
  const [a, b] = document.querySelectorAll('ul[aria-label="Comments"] > li');
  return {
    views: views.length,
    unspaced: views.filter((v) => getComputedStyle(v).getPropertyValue('--sp-2').trim() !== '8px')
      .length,
    gap: a && b ? Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom) : null,
  };
})()`;

const ready = `typeof window.replayNext === 'function'`;

const step = `(async () => {
  if (typeof window.replayNext !== 'function') return { left: 0, missing: true, ...${state} };
  const left = window.replayNext();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { left, ...${state} };
})()`;

const COMMENTS = 4;

async function replay(theme) {
  const steps = [];
  for (let left = 1; left > 0 && steps.length < 50;) {
    const now = await page.evaluate(step);
    steps.push(now);
    left = now.left;
    if (steps.length === 1)
      await page.report(`${theme}-first-comment`, [
        ...(now.missing ? ['the page has no window.replayNext()'] : []),
        ...(now.cards === 1 ? [] : [`the first step shows ${now.cards} cards, not 1`]),
        ...page.takeErrors().map((e) => `console: ${e}`),
      ]);
  }
  return steps;
}

function growthProblems(steps) {
  const last = steps.at(-1);
  const beforeLast = steps.at(-2);
  const cards = steps.map((s) => s.cards);
  return [
    ...(cards.every((n, i) => n - (cards[i - 1] ?? 0) <= 1 && n >= (cards[i - 1] ?? 0))
      ? []
      : [`the list did not grow one comment at a time: ${cards.join(' → ')}`]),
    ...(last.cards === COMMENTS ? [] : [`${last.cards} cards at the end, not ${COMMENTS}`]),
    ...(steps.slice(0, -1).every((s) => s.reviewing)
      ? []
      : ['"Reviewing…" went away before the last run ended']),
    ...(beforeLast?.cards === COMMENTS
      ? []
      : ['the last step was not a run ending after every comment was in']),
    ...(last.reviewing ? ['"Reviewing…" still shows after the last run ended'] : []),
    ...(last.repeats === 1
      ? []
      : [`the fold holds ${last.repeats} repeats, not the one duplicate`]),
  ];
}

const gaps = {};

for (const theme of ['navy', 'sand']) {
  page.takeErrors();
  await page.resize(1280, 800);
  await page.open(`theme=${theme}`);
  await page.waitFor(ready);
  const steps = await replay(theme);
  gaps[theme] = (await page.evaluate(spacing)).gap;
  await page.report(
    `${theme}-all-comments`,
    [...growthProblems(steps), ...page.takeErrors().map((e) => `console: ${e}`)],
    `cards ${steps.map((st) => st.cards).join(' → ')}`,
  );

  const label = await page.waitFor(badge);
  await sleep(500);
  await page.report(
    `${theme}-comment-map`,
    [
      ...(label ? [] : ['the comment map shows no badge on the box holding the file']),
      ...page.takeErrors().map((e) => `console: ${e}`),
    ],
    label ?? undefined,
  );
}

page.takeErrors();
await page.open('theme=navy&views=none');
await page.waitFor(ready);
const without = await page.evaluate(parent);
await page.open('theme=navy');
await page.waitFor(ready);
const withViews = await page.evaluate(parent);
const changed = ['bg', 'text', 'scrollbar']
  .filter((k) => without[k] !== withViews[k])
  .map((k) => `:root ${k}: ${without[k]} → ${withViews[k]}`);
const boxChanged =
  without.box && withViews.box
    ? ['background', 'color', 'font']
        .filter((k) => without.box[k] !== withViews.box[k])
        .map((k) => `.parent-box ${k}: ${without.box[k]} → ${withViews.box[k]}`)
    : ['the page has no .parent-box'];
await page.report('parent-untouched', [
  ...(without.bg && without.text ? [] : ['the parent sets no --bg or --text on :root']),
  ...changed,
  ...boxChanged,
  ...withViews.tokens.map((t) => `:root has review-fox's ${t}`),
  ...page.takeErrors().map((e) => `console: ${e}`),
]);

await page.open('theme=navy&parent=dark');
await page.waitFor(ready);
await page.evaluate(step);
await page.evaluate(step);
const dark = await page.evaluate(spacing);
const parentTheme = await page.evaluate('document.documentElement.dataset.theme');
await page.report(
  'parent-with-theme',
  [
    ...(parentTheme === 'dark' ? [] : [`the parent's <html> has data-theme "${parentTheme}"`]),
    ...(dark.views > 0 ? [] : ['no .review-fox-view on the page']),
    ...(dark.unspaced === 0 ? [] : [`${dark.unspaced} views have no --sp-2 of 8px`]),
    ...(dark.gap !== null && dark.gap > 0 && dark.gap === gaps.navy
      ? []
      : [`cards are ${dark.gap}px apart, not ${gaps.navy}px as without the parent's theme`]),
    ...page.takeErrors().map((e) => `console: ${e}`),
  ],
  `gap ${dark.gap}px`,
);

await page.finish();
