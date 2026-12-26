import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { RepoList } from './RepoList';

const repos = [
  { path: '/a/one/shop', name: 'shop', lastOpened: null },
  { path: '/b/two/shop', name: 'shop', lastOpened: null },
  { path: '/c/three/blog', name: 'blog', lastOpened: null },
];

describe('repo list', () => {
  it('shows each same-name repo with its full path on hover', async () => {
    render(<RepoList repos={repos} onOpen={() => {}} />);
    await userEvent.type(screen.getByLabelText('Filter repos'), 'shop');

    const list = within(screen.getByRole('list', { name: 'Repos' }));
    const cards = list.getAllByRole('button');
    expect(cards).toHaveLength(2);
    expect(list.getByTitle('/a/one/shop')).toBe(cards[0]);
    expect(list.getByTitle('/b/two/shop')).toBe(cards[1]);
  });

  it('filters on the name only, not the path', async () => {
    render(<RepoList repos={repos} onOpen={() => {}} />);
    await userEvent.type(screen.getByLabelText('Filter repos'), 'three');

    expect(screen.getByRole('status').textContent).toContain("No repos match 'three'");
  });
});
