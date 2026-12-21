import { within } from '@testing-library/react';

export const editBox = (card: HTMLElement) =>
  within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit draft' });

export const fixBox = (card: HTMLElement) =>
  within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit suggested fix' });
