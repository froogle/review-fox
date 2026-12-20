import { readFileSync } from 'node:fs';

import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FOX_BLINKER, FOX_CARRY, FOX_FACE, pixelRuns } from '../../shared/foxSprites';
import { Fox } from './Fox';

const shown = (svg: Element | null) =>
  [...(svg?.children ?? [])].findIndex((g) => g.getAttribute('display') !== 'none');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Fox', () => {
  it('draws the first frame as a hidden SVG at a whole-number scale', () => {
    const { container } = render(<Fox sprite={FOX_BLINKER} scale={3} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('width')).toBe('48');
    expect(svg?.getAttribute('height')).toBe('45');
    expect(svg?.getAttribute('shape-rendering')).toBe('crispEdges');
    expect(shown(svg)).toBe(0);
  });

  it('steps through its frames, and stands still while the tab is hidden', () => {
    const { container } = render(<Fox sprite={FOX_BLINKER} />);
    const svg = container.querySelector('svg');
    vi.advanceTimersByTime(FOX_BLINKER.ms * 5 + 40);
    expect(shown(svg)).toBe(1);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.advanceTimersByTime(FOX_BLINKER.ms * 3);
    expect(shown(svg)).toBe(1);
  });

  it('shows only its first frame when motion is reduced', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { container } = render(<Fox sprite={FOX_BLINKER} />);
    vi.advanceTimersByTime(FOX_BLINKER.ms * 6);
    expect(shown(container.querySelector('svg'))).toBe(0);
  });

  it('trots across its lane', () => {
    const { container } = render(<Fox sprite={FOX_CARRY} across />);
    const svg = container.querySelector('svg');
    vi.advanceTimersByTime(FOX_CARRY.ms * 20 + 40);
    expect(svg?.style.getPropertyValue('--at')).toBe('0.5');
  });
});

describe('the favicon', () => {
  it('is the still fox face', () => {
    const [face = []] = FOX_FACE.frames;
    const rects = pixelRuns(face)
      .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="1" fill="${r.colour}"/>`)
      .join('');
    expect(readFileSync('web/favicon.svg', 'utf8')).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -0.5 16 16" shape-rendering="crispEdges">${rects}</svg>\n`,
    );
  });
});
