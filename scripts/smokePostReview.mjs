// Post review layout check (#4): the real form (web/smoke/postReview.html) with a review long
// enough to scroll, at a wide and a narrow window and at normal and largest font size. Fails
// unless Post review stays fully visible before posting, while posting and after a failure, the
// summary fills the form, and a review type reached with Tab scrolls clear of the pinned buttons.
//   npm run smoke:post-review [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { once } from 'node:events';

import { openSmokePage, sleep } from './smokeBrowser.mjs';

const preview = {
  comments: Array.from({ length: 12 }, (_, i) => ({
    path: `src/file${i}.ts`,
    line: 2,
    endLine: 2,
    body: `Comment ${i}\n\n\`\`\`ts\nconst x = 1;\nconst y = 2;\n\`\`\``,
    draftIds: [i + 1],
  })),
  body: 'The review summary',
  summaryDraftIds: [],
  followUps: [],
  ownPr: true,
};

const github = new EventTarget(); // 'refuse' answers the post under way
const page = await openSmokePage('postReview', async (req, path) => {
  if (path.endsWith('/consolidated-preview')) return { json: preview };
  if (path.endsWith('/posted-reviews') && req.method === 'GET') return { json: [] };
  if (path.endsWith('/posted-reviews')) {
    await once(github, 'refuse');
    const error = 'GitHub rejected the review: Can not approve your own pull request';
    return { status: 502, json: { error } };
  }
  if (path.endsWith('/events')) return new Promise(() => {}); // a stream with nothing to say
  return { status: 404, json: { error: `unexpected ${req.method} ${path}` } };
});

const button = (text) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent === '${text}')`;

// What is wrong with the layout now, as a list.
const layout = `(() => {
  const dialog = document.querySelector('dialog');
  const form = dialog.querySelector('form');
  const post = ${button('Post review')};
  const summary = form.querySelector('textarea');
  const rect = post.getBoundingClientRect();
  const at = (y) => document.elementFromPoint(rect.x + rect.width / 2, y) === post;
  const style = getComputedStyle(form);
  const width = form.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return [
    dialog.scrollHeight > dialog.clientHeight || 'the review is too short to scroll',
    (at(rect.top + 1) && at(rect.bottom - 1)) || 'Post review is cut off or covered',
    Math.abs(summary.offsetWidth - width) < 1 || 'the summary does not fill the form',
    dialog.scrollWidth <= dialog.clientWidth || 'the dialog scrolls sideways',
  ].filter((p) => p !== true);
})()`;

// Puts the first review type right behind the pinned buttons, with focus just before it.
const hideReviewType = `(() => {
  const dialog = document.querySelector('dialog');
  const radio = dialog.querySelector('input[type=radio]');
  const post = ${button('Post review')};
  dialog.scrollTop += radio.getBoundingClientRect().top - post.getBoundingClientRect().top;
  const legend = dialog.querySelector('legend');
  legend.tabIndex = -1;
  legend.focus({ preventScroll: true });
})()`;
const focusedReviewType = `(() => {
  const radio = document.activeElement;
  const r = radio.getBoundingClientRect();
  if (radio.type !== 'radio') return ['Tab did not reach the review types'];
  return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === radio
    ? [] : ['a review type reached with Tab stays behind the pinned buttons'];
})()`;

async function pressTab() {
  const key = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  await sleep(200);
}

const failures = [];
async function report(name, problems) {
  const shot = await page.screenshot(`post-review-${name}`);
  console.log(`${problems.length > 0 ? 'FAIL' : 'ok'}  ${name}  ${shot}`);
  for (const p of problems) console.log(`      ${p}`);
  failures.push(...problems);
}

for (const [width, height] of [
  [1200, 800],
  [600, 700],
]) {
  for (const scale of [1, 1.5]) {
    const name = `${width}-${scale}x`;
    page.takeErrors();
    await page.resize(width, height);
    await page.open(`scale=${scale}`);
    await page.waitFor(`!!${button('Post review…')}`);
    await page.evaluate(`${button('Post review…')}.click()`);
    await page.waitFor(`!!document.querySelector('dialog form')`);
    await report(`${name}-before`, await page.evaluate(layout));

    await page.evaluate(hideReviewType);
    await pressTab();
    await report(`${name}-tab`, await page.evaluate(focusedReviewType));

    await page.evaluate(`document.querySelector('dialog').scrollTop = 0`);
    const errors = page.takeErrors(); // the refused post logs one of its own
    await page.evaluate(`${button('Post review')}.click()`);
    await page.waitFor(`!!document.querySelector('form .steps')`);
    await report(`${name}-posting`, await page.evaluate(layout));

    github.dispatchEvent(new Event('refuse'));
    await page.waitFor(`!!document.querySelector('form [role=alert]')`);
    await report(`${name}-failed`, [
      ...(await page.evaluate(layout)),
      ...errors.map((e) => `console: ${e}`),
    ]);
  }
}

await page.close();
process.exit(failures.length > 0 ? 1 : 0);
