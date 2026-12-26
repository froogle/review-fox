import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { JSX } from 'react';
import { expect, it } from 'vitest';

import { LeaveQuestion } from './LeaveQuestion';
import { askLeave, askViewChange, useBlockUnload } from './useBlockUnload';

function Holding({ survivesViewChange = false }: { survivesViewChange?: boolean }): null {
  useBlockUnload(true, { survivesViewChange });
  return null;
}

const holdingText = (survivesViewChange = false): JSX.Element => (
  <>
    <Holding survivesViewChange={survivesViewChange} />
    <LeaveQuestion />
  </>
);

const question = () => screen.queryByRole('dialog', { name: 'Leave this screen?' });

const ask = (asking: () => Promise<boolean>): Promise<boolean> => {
  let answer!: Promise<boolean>;
  act(() => {
    answer = asking();
  });
  return answer;
};

it('asks in the page while text is held, and Leave answers yes', async () => {
  render(holdingText());
  const answer = ask(askLeave);

  const dialog = await screen.findByRole('dialog', { name: 'Leave this screen?' });
  expect(dialog.textContent).toContain('Text you have not saved will be lost.');
  expect(screen.getByRole('button', { name: 'Leave' }).classList.contains('danger')).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stay' }));
  await userEvent.click(screen.getByRole('button', { name: 'Leave' }));

  await expect(answer).resolves.toBe(true);
  expect(question()).toBeNull();
});

it('answers no on Stay', async () => {
  render(holdingText());
  const answer = ask(askLeave);

  await userEvent.click(await screen.findByRole('button', { name: 'Stay' }));

  await expect(answer).resolves.toBe(false);
  expect(question()).toBeNull();
});

it('answers no on Esc', async () => {
  render(holdingText());
  const answer = ask(askLeave);
  await screen.findByRole('dialog', { name: 'Leave this screen?' });

  await userEvent.keyboard('{Escape}');

  await expect(answer).resolves.toBe(false);
  expect(question()).toBeNull();
});

it('answers yes at once and shows nothing when no text is held', async () => {
  render(<LeaveQuestion />);

  await expect(ask(askLeave)).resolves.toBe(true);
  await expect(ask(askViewChange)).resolves.toBe(true);
  expect(question()).toBeNull();
});

it('asks on leaving but not on a view change for text kept across views', async () => {
  render(holdingText(true));

  await expect(ask(askViewChange)).resolves.toBe(true);
  expect(question()).toBeNull();

  const answer = ask(askLeave);
  await userEvent.click(await screen.findByRole('button', { name: 'Leave' }));
  await expect(answer).resolves.toBe(true);
});

it('shows one question for two asks at once, and gives both the answer', async () => {
  render(holdingText());
  const first = ask(askLeave);
  const second = ask(askViewChange);

  await screen.findByRole('dialog', { name: 'Leave this screen?' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Stay' }));

  await expect(first).resolves.toBe(false);
  await expect(second).resolves.toBe(false);
});

it('fails loudly when text is held and no question is mounted', async () => {
  render(<Holding />);

  await expect(ask(askLeave)).rejects.toThrow(/LeaveQuestion/);
});

const answeredWithin = (answer: Promise<boolean>, ms = 1000): Promise<boolean> =>
  Promise.race([
    answer,
    new Promise<boolean>((_, reject) =>
      setTimeout(() => reject(new Error('the question was never answered')), ms),
    ),
  ]);

it('an open question that goes away answers Stay, and the next ask is fresh', async () => {
  const { rerender } = render(holdingText());
  const first = ask(askLeave);
  await screen.findByRole('dialog', { name: 'Leave this screen?' });

  rerender(<Holding />);

  await expect(answeredWithin(first)).resolves.toBe(false);
  await expect(ask(askLeave)).rejects.toThrow(/no LeaveQuestion is mounted/);

  rerender(holdingText());
  const next = ask(askLeave);
  await userEvent.click(await screen.findByRole('button', { name: 'Leave' }));
  await expect(answeredWithin(next)).resolves.toBe(true);
});
