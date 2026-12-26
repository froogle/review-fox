const hasText = (selector, texts) =>
  `(() => { const text = document.querySelector(${JSON.stringify(selector)})?.textContent ?? '';
    return ${JSON.stringify(texts)}.every((t) => text.includes(t)); })()`;

const screens = (repo, session) => [
  {
    name: 'home',
    hash: '#/',
    ready: hasText('ul[aria-label="Repos"]', [repo.path]),
  },
  {
    name: 'repo',
    hash: `#/repo/${encodeURIComponent(repo.path)}`,
    ready: hasText('body', [
      'No PRs with feedback waiting.',
      'No review requests.',
      'You have no open PRs.',
    ]),
  },
  {
    name: 'session',
    hash: `#/session/${session.id}`,
    ready: hasText('ul[aria-label="Changed files"]', [
      'src/price.ts',
      'src/list.ts',
      'src/stock.ts',
    ]),
  },
];

export async function takeShots(browser, { base, repo, session, width }) {
  await browser.resize(width, 800);
  await browser.open(base);
  for (const screen of screens(repo, session)) {
    await browser.evaluate(`location.hash = ${JSON.stringify(screen.hash)}`);
    const ready = await browser.waitFor(screen.ready);
    const problems = [...browser.takeErrors(), ...(ready ? [] : ['never became ready'])];
    await browser.report(screen.name, problems);
  }
}
