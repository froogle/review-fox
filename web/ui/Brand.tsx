import type { JSX } from 'react';

import { FOX_FACE } from '../../shared/foxSprites';
import { Fox } from './Fox';

export function Brand({ scale = 2 }: { scale?: number }): JSX.Element {
  return (
    <span className="brand">
      <Fox sprite={FOX_FACE} scale={scale} />
      <span className="brand-words">review-fox</span>
    </span>
  );
}
