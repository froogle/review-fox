// Monaco smoke check (#30): the real DiffEditor and CodeEditor (web/smoke/monaco.html) on a Ruby
// diff and a TypeScript file, in a dark and a light theme. Fails unless both editors show
// several syntax colours, the diff shows inserted/removed tinting, and nothing logs an error
// (also while switching files in both editors).
//   npm run smoke:monaco [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './browser.mjs';

const page = await openSmokePage('monaco');
await page.resize(1000, 640);

// Distinct token colours per editor and the diff's decorations.
const probe = `(() => {
  const colours = (sel) => new Set([...document.querySelectorAll(sel + ' .view-line span[class*=mtk]')]
    .filter((s) => s.textContent.trim()).map((s) => getComputedStyle(s).color)).size;
  const diff = document.querySelector('[data-smoke=diff]');
  return {
    diffColours: colours('[data-smoke=diff] .editor.modified'),
    codeColours: colours('[data-smoke=code]'),
    inserted: diff.querySelectorAll('.line-insert, .char-insert').length,
    removed: diff.querySelectorAll('.char-delete, .inline-deleted-text, .line-delete').length,
  };
})()`;

for (const theme of ['navy', 'paper']) {
  page.takeErrors();
  await page.open(`theme=${theme}`);
  await page.waitFor(`(() => {
    if (!document.querySelector('[data-smoke=diff]')) return false;
    const r = ${probe};
    return r.diffColours >= 3 && r.codeColours >= 3 && r.inserted > 0 && r.removed > 0;
  })()`);
  const result = await page.evaluate(probe);
  // Switch files in both editors (unmount + mount, as CodePane does) and back: nothing may log.
  for (let i = 0; i < 4; i++) {
    await page.evaluate('window.smokeSwitch()');
    await sleep(400);
  }
  await sleep(500); // let late worker errors arrive
  const problems = [
    result?.diffColours >= 3 || `diff: ${result?.diffColours} token colours (want >= 3)`,
    result?.codeColours >= 3 || `code view: ${result?.codeColours} token colours (want >= 3)`,
    result?.inserted > 0 || 'diff: no inserted-line tint',
    result?.removed > 0 || 'diff: no removed-line marks',
    ...page.takeErrors().map((e) => `console: ${e}`),
  ].filter((p) => p !== true);
  await page.report(theme, problems, JSON.stringify(result));
}

const headSide = '[data-smoke=diff] .editor.modified';
const codeLines = `[...document.querySelectorAll('${headSide} .view-line')]
  .filter((r) => !r.closest('.view-zones'))
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)`;

async function selectCodeRows(first, last) {
  const { from, to } = await page.evaluate(`(() => {
    const rows = ${codeLines};
    const a = rows[${first}].firstElementChild.getBoundingClientRect();
    const b = rows[${last}].lastElementChild.getBoundingClientRect();
    return {
      from: { x: a.left + 1, y: a.top + a.height / 2 },
      to: { x: b.right - 1, y: b.top + b.height / 2 },
    };
  })()`);
  const mouse = (type, { x, y }) =>
    page.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
  await mouse('mousePressed', from);
  await mouse('mouseMoved', to);
  await mouse('mouseReleased', to);
}

const MONACO_ROUNDING_PX = 1;

async function actionsAfterSelecting(first, last, onRow) {
  await selectCodeRows(first, last);
  await page.waitFor(`!!document.querySelector('.explain-actions')?.getBoundingClientRect().width`);
  await sleep(200);
  return page.evaluate(`(() => {
    const actions = document.querySelector('.explain-actions').getBoundingClientRect();
    const editor = document.querySelector('${headSide}').getBoundingClientRect();
    const rows = ${codeLines};
    const line = rows[${onRow}].getBoundingClientRect();
    const lineEnd = rows[${onRow}].lastElementChild.getBoundingClientRect().right;
    const text = rows
      .flatMap((r) => [...r.querySelectorAll('span[class*=mtk]')])
      .filter((s) => s.textContent.trim())
      .map((s) => s.getBoundingClientRect());
    return {
      covered: text.some((t) => t.left < actions.right && actions.left < t.right - ${MONACO_ROUNDING_PX} && t.top < actions.bottom && actions.top < t.bottom),
      offLine: actions.top < line.top - ${MONACO_ROUNDING_PX} || actions.top > line.bottom,
      notAtEnd: actions.left < lineEnd - ${MONACO_ROUNDING_PX},
      outside: actions.left < editor.left - ${MONACO_ROUNDING_PX} || actions.right > editor.right + ${MONACO_ROUNDING_PX},
    };
  })()`);
}

const rowStarting = (start) =>
  page.evaluate(
    `${codeLines}.findIndex((r) => r.textContent.trim().startsWith(${JSON.stringify(start)}))`,
  );
const shortLine = await actionsAfterSelecting(0, 0, 0);
async function narrowUntilLongLineEndsBesideEdge() {
  const roomLeftForButtonsPx = 80;
  let nextRow = -1;
  for (let width = 1000; width > 600; width -= 7) {
    await page.evaluate(`document.querySelector('[data-smoke=diff]').style.width = '${width}px'`);
    await sleep(150);
    nextRow = await rowStarting('puts');
    const room = await page.evaluate(`(() => {
      const last = ${codeLines}[${nextRow} - 1].lastElementChild.getBoundingClientRect();
      return document.querySelector('${headSide}').getBoundingClientRect().right - last.right;
    })()`);
    if (room < roomLeftForButtonsPx) break;
  }
  return nextRow;
}
const wrapped = await narrowUntilLongLineEndsBesideEdge();
const rowAboveLongLine = 3;
const longLine = await actionsAfterSelecting(rowAboveLongLine + 1, wrapped - 1, rowAboveLongLine);
await page.report('selection-actions', [
  ...(shortLine.covered ? ['the ? / Comment buttons cover code'] : []),
  ...(shortLine.offLine ? ['the ? / Comment buttons are not on the selected line'] : []),
  ...(longLine.offLine
    ? ['after selecting a wrapped line, the buttons are not on the line above it']
    : []),
  ...(longLine.notAtEnd
    ? ['after selecting a wrapped line, the buttons are not at the end of the line above it']
    : []),
  ...(longLine.covered ? ['after selecting a wrapped line, the buttons cover code'] : []),
  ...(longLine.outside
    ? ['after selecting a wrapped line, the buttons reach outside the editor']
    : []),
  ...(wrapped < 6 ? ['the long line did not wrap'] : []),
  ...page.takeErrors().map((e) => `console: ${e}`),
]);

await page.finish();
