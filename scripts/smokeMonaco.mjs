// Monaco smoke check (#30): production-builds web/smoke/monaco.html (the real DiffEditor and
// CodeEditor on a Ruby diff and a TypeScript file) with the app's Vite config, serves it, and
// drives headless Chromium over CDP in a dark and a light theme. Fails unless both editors show
// several syntax colours, the diff shows inserted/removed tinting, and nothing logs an error
// (also while switching files in both editors).
//   npm run smoke:monaco [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './smokeBrowser.mjs';

const page = await openSmokePage('monaco');
await page.setWindow(1000, 640);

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

// Polls the probe until both editors are coloured and the diff is tinted, or 15 s pass;
// returns the last probe result.
async function waitForEditors() {
  let result;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    result = await page.evaluate(probe);
    if (
      result &&
      result.diffColours >= 3 &&
      result.codeColours >= 3 &&
      result.inserted &&
      result.removed
    )
      break;
  }
  return result;
}

let failed = false;
for (const theme of ['navy', 'paper']) {
  await page.open(`theme=${theme}`);
  const result = await waitForEditors();
  // Switch files in both editors (unmount + mount, as CodePane does) and back: nothing may log.
  for (let i = 0; i < 4; i++) {
    await page.evaluate('window.smokeSwitch()');
    await sleep(400);
  }
  await sleep(500); // let late worker errors arrive
  const shot = await page.screenshot(`monaco-${theme}`);
  const problems = [
    result?.diffColours >= 3 || `diff: ${result?.diffColours} token colours (want >= 3)`,
    result?.codeColours >= 3 || `code view: ${result?.codeColours} token colours (want >= 3)`,
    result?.inserted > 0 || 'diff: no inserted-line tint',
    result?.removed > 0 || 'diff: no removed-line marks',
    ...page.errors().map((e) => `console: ${e}`),
  ].filter((p) => p !== true);
  console.log(
    `${problems.length > 0 ? 'FAIL' : 'ok'}  ${theme}  ${JSON.stringify(result)}  ${shot}`,
  );
  for (const p of problems) console.log(`      ${p}`);
  failed ||= problems.length > 0;
}

page.close();
process.exit(failed ? 1 : 0);
