//   npm run smoke:post-review [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { once } from 'node:events';

import { openSmokePage, sleep } from './browser.mjs';

let preview = {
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
  leftOut: { undecided: 1, stale: 2 },
};

const empty = {
  comments: [],
  body: '',
  summaryDraftIds: [],
  followUps: [],
  ownPr: false,
  leftOut: { undecided: 4, stale: 0 },
};
const full = preview;

const github = new EventTarget(); // 'refuse' answers the post under way
const claude = new EventTarget(); // 'merge' answers the consolidation under way
const page = await openSmokePage('postReview', async (req, path) => {
  if (path.endsWith('/consolidated-preview')) {
    await once(claude, 'merge');
    return { json: preview };
  }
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

const TOO_SHORT = 'the review is too short to scroll';
const layout = `(() => {
  const dialog = document.querySelector('dialog');
  const form = dialog.querySelector('form');
  const post = ${button('Post review')};
  const summary = form.querySelector('textarea[aria-label="Review summary"]');
  const rect = post.getBoundingClientRect();
  const at = (y) => document.elementFromPoint(rect.x + rect.width / 2, y) === post;
  const style = getComputedStyle(form);
  const width = form.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return [
    dialog.scrollHeight > dialog.clientHeight || ${JSON.stringify(TOO_SHORT)},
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

const FIRST_COMMENT = `document.querySelector('textarea[aria-label="Comment on src/file0.ts:2"]')`;
const TYPED = ' typed in the preview';
const typeIntoFirstComment = `(() => {
  const box = ${FIRST_COMMENT};
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
})()`;
const commentsDisabled = `[...document.querySelectorAll('textarea[aria-label^="Comment on"]')]
  .filter((box) => !box.disabled)
  .map((box) => box.getAttribute('aria-label') + ' can be edited while posting')`;
const typedKept = `${FIRST_COMMENT}.value.endsWith(${JSON.stringify(TYPED)})
  ? [] : ['the text typed into a comment was lost']`;

const SKIP = 'Skip: use unconsolidated preview';
const dialogFocus = `(() => {
  const focused = document.activeElement;
  return focused === document.querySelector('dialog')
    ? [] : ['focus is on ' + focused.tagName + ' "' + focused.textContent.slice(0, 40) + '", not the dialog'];
})()`;

const accepted = {
  id: 1,
  state: 'accepted',
  stale: false,
  followUp: null,
  body: 'Accepted after the preview was built',
  suggestedFix: null,
  file: 'src/file0.ts',
  line: 2,
  endLine: 2,
  onDiff: true,
};

const staleState = (notice, postEnabled) => `(() => {
  const dialog = document.querySelector('dialog');
  const rebuild = ${button('Rebuild preview')};
  const post = ${button('Post review')};
  const covers = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const r = rebuild.getBoundingClientRect();
  const at = (y) => document.elementFromPoint(r.x + r.width / 2, y) === rebuild;
  const others = [post, ${button('Cancel')}].map((b) => b.getBoundingClientRect());
  return [
    dialog.textContent.includes(${JSON.stringify(notice)}) || 'the notice is missing',
    (at(r.top + 1) && at(r.bottom - 1)) || 'Rebuild preview is cut off or covered',
    others.every((o) => !covers(r, o)) || 'Rebuild preview overlaps Post review or Cancel',
    post.disabled !== ${postEnabled} || 'Post review is ${postEnabled ? 'disabled' : 'enabled'}',
  ].filter((p) => p !== true);
})()`;

const NOTHING_TO_POST = 'Nothing to post yet: accept drafts, or write a summary.';
const nothingToPost = `(() => {
  const post = ${button('Post review')};
  const line = [...document.querySelectorAll('.post-actions [role=status]')]
    .find((p) => p.textContent === ${JSON.stringify(NOTHING_TO_POST)});
  if (!line) return ['the nothing-to-post line is not in the pinned footer'];
  const r = line.getBoundingClientRect();
  return [
    r.bottom <= post.getBoundingClientRect().top || 'the nothing-to-post line is not above Post review',
    line.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) ||
      'the nothing-to-post line is covered',
    post.disabled || 'Post review is enabled',
  ].filter((p) => p !== true);
})()`;

async function openPreview(scale) {
  await page.open(`scale=${scale}`);
  await page.waitFor(`!!${button('Post review…')}`);
  await page.evaluate(`${button('Post review…')}.click()`);
  await page.waitFor(`!!${button(SKIP)}`);
  claude.dispatchEvent(new Event('merge'));
  if (!(await page.waitFor(`!!document.querySelector('dialog form')`)))
    throw new Error('the preview did not show');
}

async function reopenAfter(change) {
  await page.evaluate(`${button('Cancel')}.click()`);
  await page.waitFor(`!document.querySelector('dialog')`);
  await page.evaluate(change);
  await page.evaluate(`${button('Post review…')}.click()`);
  await page.waitFor(`!!${button('Rebuild preview')}`);
}

const TAB = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
async function press(key) {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  await sleep(200);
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
    await page.evaluate(`${button('Post review…')}.focus()`);
    await press(ENTER);
    await page.waitFor(`!!${button(SKIP)}`);
    const opened = await page.evaluate(dialogFocus);
    await press(ENTER);
    const skipped = !(await page.evaluate(`!!${button(SKIP)}`));
    await page.report(`${name}-merging`, [
      ...opened,
      ...(skipped ? ['a second Enter skips the merge'] : []),
    ]);

    claude.dispatchEvent(new Event('merge'));
    if (!(await page.waitFor(`!!document.querySelector('dialog form')`)))
      throw new Error('the preview did not show');
    await page.report(`${name}-focus`, await page.evaluate(dialogFocus));
    await page.report(`${name}-before`, await page.evaluate(layout));

    await page.evaluate(hideReviewType);
    await press(TAB);
    await page.report(`${name}-tab`, await page.evaluate(focusedReviewType));

    await page.evaluate(typeIntoFirstComment);
    await page.send('Input.insertText', { text: TYPED });

    await page.evaluate(`document.querySelector('dialog').scrollTop = 0`);
    const errors = page.takeErrors(); // the refused post logs one of its own
    await page.evaluate(`${button('Post review')}.click()`);
    await page.waitFor(`!!document.querySelector('form .steps')`);
    await page.report(`${name}-posting`, [
      ...(await page.evaluate(layout)),
      ...(await page.evaluate(commentsDisabled)),
    ]);

    github.dispatchEvent(new Event('refuse'));
    await page.waitFor(`!!document.querySelector('form [role=alert]')`);
    await page.report(`${name}-failed`, [
      ...(await page.evaluate(layout)),
      ...(await page.evaluate(typedKept)),
      ...errors.map((e) => `console: ${e}`),
    ]);

    await reopenAfter(`showPostReview('h', [${JSON.stringify(accepted)}])`);
    await page.report(`${name}-drafts-changed`, [
      ...(await page.evaluate(layout)),
      ...(await page.evaluate(staleState('The drafts changed since this preview was built', true))),
    ]);

    await reopenAfter(`showPostReview('moved', [${JSON.stringify(accepted)}])`);
    await page.report(`${name}-moved`, [
      ...(await page.evaluate(layout)),
      ...(await page.evaluate(staleState('The session moved to new commits', false))),
    ]);

    preview = empty;
    await openPreview(scale);
    await page.report(`${name}-empty`, [
      ...(await page.evaluate(layout)).filter((p) => p !== TOO_SHORT),
      ...(await page.evaluate(nothingToPost)),
    ]);
    await page.evaluate(hideReviewType);
    await press(TAB);
    await page.report(`${name}-empty-tab`, await page.evaluate(focusedReviewType));
    preview = full;
  }
}

await page.finish();
