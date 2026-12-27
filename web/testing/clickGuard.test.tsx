import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';

const lostClick = /re-rendered between press and release; the click went nowhere/;

function RekeyedLink({ onOpen }: { onOpen: () => void }) {
  const [key, setKey] = useState(0);
  return (
    <p>
      <a
        key={key}
        href="#open"
        onMouseDown={() => {
          setKey((k) => k + 1);
        }}
        onClick={(e) => {
          e.preventDefault();
          onOpen();
        }}
      >
        src/app.ts:70
      </a>
    </p>
  );
}

function SelfRemovingButton({ onPress }: { onPress: () => void }) {
  const [shown, setShown] = useState(true);
  if (!shown) return <p>gone</p>;
  return (
    <button
      type="button"
      onClick={() => {
        onPress();
        setShown(false);
      }}
    >
      Remove me
    </button>
  );
}

test('a click on a link replaced while it is pressed fails at the click, naming the cause', async () => {
  const onOpen = vi.fn();
  render(<RekeyedLink onOpen={onOpen} />);

  await expect(userEvent.click(screen.getByRole('link'))).rejects.toThrow(lostClick);
  expect(onOpen).not.toHaveBeenCalled();
});

test('a plain button click goes through to its handler', async () => {
  const onPress = vi.fn();
  render(
    <button type="button" onClick={onPress}>
      Press
    </button>,
  );

  await userEvent.click(screen.getByRole('button', { name: 'Press' }));

  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a button that removes itself in its own click handler does not trip the guard', async () => {
  const onPress = vi.fn();
  render(<SelfRemovingButton onPress={onPress} />);

  await userEvent.click(screen.getByRole('button', { name: 'Remove me' }));

  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.getByText('gone').isConnected).toBe(true);
});

test('a click fired at a detached element with no press before it does not trip the guard', () => {
  const button = document.createElement('button');
  const onClick = vi.fn();
  button.addEventListener('click', onClick);

  expect(() => fireEvent.click(button)).not.toThrow();
  expect(onClick).toHaveBeenCalledTimes(1);
});

test('a finished click, then the element removed and clicked again, does not trip the guard', async () => {
  const onPress = vi.fn();
  const { unmount } = render(
    <button type="button" onClick={onPress}>
      Press
    </button>,
  );
  const button = screen.getByRole('button', { name: 'Press' });
  await userEvent.click(button);
  unmount();

  expect(button.isConnected).toBe(false);
  expect(() => fireEvent.click(button)).not.toThrow();
});

let heldButton: HTMLElement | undefined;

test('a press still held when a test ends is set up for the next test', async () => {
  render(<button type="button">Hold</button>);
  heldButton = screen.getByRole('button', { name: 'Hold' });

  await userEvent.pointer({ keys: '[MouseLeft>]', target: heldButton });

  expect(heldButton.isConnected).toBe(true);
});

test('a press held at the end of the last test does not carry into this one', () => {
  expect(heldButton?.isConnected).toBe(false);
  expect(() => heldButton && fireEvent.click(heldButton)).not.toThrow();
});
