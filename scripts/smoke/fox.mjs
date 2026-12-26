import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { openSmokePage, sleep } from './browser.mjs';

const page = await openSmokePage('fox');
const shots = resolve(process.argv[2] ?? '.');

const click = (text) =>
  page.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '${text}').click()`,
  );

async function typeInto(selector, text) {
  await page.evaluate(`document.querySelector('${selector}').focus()`);
  await page.send('Input.insertText', { text });
}

const TILE_ROOM = 4;

const foxProblems = (name, fox) => `(() => {
  const box = document.querySelector('[data-placement="${name}"]');
  const svg = box?.querySelector('[data-fox="${fox}"]');
  if (!svg) return ['no ${fox} fox in ${name}'];
  const [, , w, h] = svg.getAttribute('viewBox').split(' ').map(Number);
  const r = svg.getBoundingClientRect();
  const tile = svg.closest('.agent-card > .card-icon')?.getBoundingClientRect();
  const room = tile && Math.min(r.top - tile.top, tile.bottom - r.bottom, r.left - tile.left, tile.right - r.right);
  return [
    Number.isInteger(r.width / w) && r.width / w === r.height / h || 'the fox is not drawn at a whole-number scale',
    box.textContent.trim().length > 0 || 'the fox has no text beside it',
    room === undefined || room >= ${TILE_ROOM} || \`the fox has \${room}px of room in its tile\`,
  ].filter((p) => p !== true);
})()`;

const tileProblems = () =>
  page.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('[data-placement="agents"] .agent-card > .card-icon')];
    const initials = tiles.map((t) => t.querySelector('.agent-initial')?.textContent ?? '');
    const states = tiles.map((t) => t.dataset.state);
    return [
      ...initials.filter((i) => i === '').map(() => 'an agent tile has no initial'),
      ...(new Set(initials).size < initials.length ? ['two agent tiles have the same initial: ' + initials.join(' ')] : []),
      ...['clean', 'no-rules', 'error'].filter((s) => !states.includes(s)).map((s) => 'no agent tile shows the ' + s + ' state'),
    ];
  })()`);

const BADGE_OVERLAP = 1;

const badgeProblems = () =>
  page.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('[data-placement="agents"] .agent-card > .agent-tile')];
    const sizes = tiles.map((t) => t.getBoundingClientRect().width);
    if (sizes.length === 0 || sizes.some((s) => Math.round(s) !== 44))
      return ['the tiles are ' + sizes.join(', ') + 'px, not 44px'];
    return tiles.flatMap((t) => {
      const name = t.closest('.agent-card').querySelector('.card-label').firstChild.textContent;
      const fox = t.querySelector('.fox');
      if (!fox) return [];
      const f = fox.getBoundingClientRect();
      const scale = f.width / Number(fox.getAttribute('viewBox').split(' ')[2]);
      const b = t.querySelector('.agent-initial').getBoundingClientRect();
      const card = t.closest('.agent-card').getBoundingClientRect();
      const overlap = Math.max(0, ...[...fox.querySelectorAll('rect')].map((r) => {
        const left = f.left + Number(r.getAttribute('x')) * scale;
        const top = f.top + Number(r.getAttribute('y')) * scale;
        const right = left + Number(r.getAttribute('width')) * scale;
        const bottom = top + Number(r.getAttribute('height')) * scale;
        return Math.min(
          Math.max(0, Math.min(right, b.right) - Math.max(left, b.left)),
          Math.max(0, Math.min(bottom, b.bottom) - Math.max(top, b.top)),
        );
      }));
      const inside = b.left >= card.left && b.right <= card.right && b.top >= card.top && b.bottom <= card.bottom;
      return [
        overlap <= ${BADGE_OVERLAP} || name + "'s badge covers " + overlap + 'px of its fox',
        inside || name + "'s badge is outside its card",
      ].filter((p) => p !== true);
    });
  })()`);

async function shoot(name, fox, label) {
  const rect = await page.evaluate(`(() => {
    const r = document.querySelector('[data-placement="${name}"]').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 };
  })()`);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: rect });
  const file = join(shots, `fox-${label}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  const problems = await page.evaluate(foxProblems(name, fox));
  console.log([problems.length > 0 ? 'FAIL' : 'ok', label, file].join('  '));
  return problems.map((p) => `${label}: ${p}`);
}

const GALLERY = [
  ['home', 'face'],
  ['home', 'peek'],
  ['dig', 'dig'],
  ['sleep', 'sleep'],
  ['agents', 'happy'],
  ['agents', 'face'],
  ['agents', 'sorry'],
  ['map', 'map'],
  ['ponder', 'ponder'],
  ['perk', 'perk'],
  ['tilt', 'tilt'],
  ['shake', 'shake'],
  ['carry', 'carry'],
];

const problems = [];
for (const scale of ['1', '1.5']) {
  page.takeErrors();
  await page.resize(1440, 1400);
  await page.open('');
  await page.evaluate(`document.documentElement.style.setProperty('--font-scale', '${scale}')`);
  await page.waitFor(`!!document.querySelector('[data-placement="carry"] button')`);
  await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await typeInto('input[type=search]', 'zzz');
  await click('Re-run everything');
  const confirm = `[...document.querySelectorAll('button.btn-primary')].find((b) => b.textContent.trim() === 'Re-run everything' && !b.disabled)`;
  await page.waitFor(`!!${confirm}`);
  await page.evaluate(`${confirm}.click()`);
  await click('Post review…');
  await sleep(1000);
  for (const [name, fox] of GALLERY)
    problems.push(...(await shoot(name, fox, `${name}-${fox}-${scale}`)));
  const tiles = await tileProblems();
  const wideBadges = await badgeProblems();
  await page.evaluate(`document.querySelector('[data-placement="agents"]').style.width = '220px'`);
  await sleep(100);
  const narrowBadges = await badgeProblems();
  const narrowTiles = await tileProblems();
  problems.push(
    ...tiles.map((p) => `agents-${scale}: ${p}`),
    ...wideBadges.map((p) => `agents-${scale}: ${p}`),
    ...narrowBadges.map((p) => `agents-narrow-${scale}: ${p}`),
    ...narrowTiles.map((p) => `agents-narrow-${scale}: ${p}`),
    ...page.takeErrors().map((e) => `console: ${e}`),
  );
  await page.report(`gallery-${scale}`, []);
}

for (const [post, fox] of [
  ['hold', 'carry'],
  ['answer', 'hop'],
]) {
  await page.open(`post=${post}`);
  await page.waitFor(`!!document.querySelector('[data-placement="carry"] button')`);
  await click('Post review…');
  await page.waitFor(`!!document.querySelector('dialog form button[type=submit]')`);
  await page.evaluate(`document.querySelector('dialog form button[type=submit]').click()`);
  await sleep(1000);
  const found = await page.evaluate(`!!document.querySelector('dialog [data-fox="${fox}"]')`);
  if (!found) problems.push(`posting ${post}: no ${fox} fox`);
  await page.report(`posting-${post}`, []);
}

await page.report('all', [...problems, ...page.takeErrors().map((e) => `console: ${e}`)]);
await page.finish();
