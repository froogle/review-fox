// Harness page for scripts/smokePostReview.mjs: the real post review flow on its own. The script's
// server answers its API calls. `?scale=` sets the app's font scale.
import '../styles.css';
import '../themes.css';

import { createRoot } from 'react-dom/client';

import { PostReview } from '../PostReview';

const scale = new URLSearchParams(location.search).get('scale') ?? '1';
document.documentElement.style.setProperty('--font-scale', scale);

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(
  <PostReview
    sessionId={1}
    onPosted={() => {
      // the harness never posts a review successfully
    }}
  />,
);
