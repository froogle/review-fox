import { type JSX, useEffect, useMemo, useRef } from 'react';

import { type FoxFrame, type FoxSprite, pixelRuns } from '../../shared/foxSprites';
import { prefersReducedMotion } from './prefersReducedMotion';

const LANE_STEPS = 40;
const LANE_REST = 8;

type Ticker = (elapsed: number) => void;

const tickers = new Map<Ticker, number>();
const loop: { request: number; last: number | null } = { request: 0, last: null };

function tick(now: number) {
  const step = loop.last === null || document.hidden ? 0 : now - loop.last;
  loop.last = now;
  for (const [ticker, elapsed] of tickers) {
    tickers.set(ticker, elapsed + step);
    ticker(elapsed + step);
  }
  loop.request = requestAnimationFrame(tick);
}

function onTick(ticker: Ticker): () => void {
  tickers.set(ticker, 0);
  if (loop.request === 0) loop.request = requestAnimationFrame(tick);
  return () => {
    tickers.delete(ticker);
    if (tickers.size > 0) return;
    cancelAnimationFrame(loop.request);
    loop.request = 0;
    loop.last = null;
  };
}

function distinctFrames(frames: readonly FoxFrame[]) {
  const keys = frames.map((f) => f.join('\n'));
  const distinct = [...new Set(keys)];
  return { distinct, order: keys.map((k) => distinct.indexOf(k)) };
}

export function Fox({
  sprite,
  scale = 2,
  across = false,
}: {
  sprite: FoxSprite;
  scale?: number;
  across?: boolean;
}): JSX.Element {
  const svg = useRef<SVGSVGElement>(null);
  const { frames, ms } = sprite;
  const { distinct, order } = useMemo(() => distinctFrames(frames), [frames]);
  const first = frames[0] ?? [];
  const width = first[0]?.length ?? 0;
  const height = first.length;

  useEffect(() => {
    const el = svg.current;
    if (!el || (!across && frames.length < 2) || prefersReducedMotion()) return;
    const groups = [...el.children];
    let shown = -1;
    return onTick((elapsed) => {
      const step = Math.floor(elapsed / ms);
      if (step === shown) return;
      shown = step;
      const frame = order[step % order.length] ?? 0;
      for (const [i, g] of groups.entries()) g.setAttribute('display', i === frame ? '' : 'none');
      if (!across) return;
      const at = step % (LANE_STEPS + LANE_REST);
      el.style.visibility = at > LANE_STEPS ? 'hidden' : '';
      el.style.setProperty('--at', String(Math.min(at, LANE_STEPS) / LANE_STEPS));
    });
  }, [frames.length, ms, order, across]);

  const picture = (
    <svg
      ref={svg}
      className="fox"
      data-fox={sprite.name}
      width={width * scale}
      height={height * scale}
      viewBox={`0 0 ${width} ${height}`}
      shapeRendering="crispEdges"
      aria-hidden
    >
      {distinct.map((key, i) => (
        <g key={key} display={i === order[0] ? undefined : 'none'}>
          {pixelRuns(key.split('\n')).map((r) => (
            <rect
              key={`${r.x},${r.y}`}
              x={r.x}
              y={r.y}
              width={r.width}
              height={1}
              fill={r.colour}
            />
          ))}
        </g>
      ))}
    </svg>
  );
  return across ? <div className="fox-lane">{picture}</div> : picture;
}
