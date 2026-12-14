// Monaco smoke check (#30): the real DiffEditor and CodeEditor (web/smoke/monaco.html) on a Ruby
// diff and a TypeScript file, in a dark and a light theme. Fails unless both editors show
// several syntax colours, the diff shows inserted/removed tinting, and nothing logs an error
// (also while switching files in both editors).
//   npm run smoke:monaco [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './smokeBrowser.mjs';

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

let failed = false;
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
  const shot = await page.screenshot(`monaco-${theme}`);
  const problems = [
    result?.diffColours >= 3 || `diff: ${result?.diffColours} token colours (want >= 3)`,
    result?.codeColours >= 3 || `code view: ${result?.codeColours} token colours (want >= 3)`,
    result?.inserted > 0 || 'diff: no inserted-line tint',
    result?.removed > 0 || 'diff: no removed-line marks',
    ...page.takeErrors().map((e) => `console: ${e}`),
  ].filter((p) => p !== true);
  console.log(
    `${problems.length > 0 ? 'FAIL' : 'ok'}  ${theme}  ${JSON.stringify(result)}  ${shot}`,
  );
  for (const p of problems) console.log(`      ${p}`);
  failed ||= problems.length > 0;
}

await page.close();
process.exit(failed ? 1 : 0);
