// Harness page for scripts/smoke/postReview.mjs: the real post review flow on its own. The script's
// server answers its API calls. `?scale=` sets the app's font scale.
import '../styles/index.css';
import '../styles/themes.css';

import { createRoot } from 'react-dom/client';

import { PostReview } from '../posting/PostReview';
import { SessionProviders } from '../testing/sessionProviders';

const scale = new URLSearchParams(location.search).get('scale') ?? '1';
document.documentElement.style.setProperty('--font-scale', scale);

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(
  <SessionProviders>
    <PostReview
      sessionId={1}
      headSha="h"
      drafts={[]}
      reloadDrafts={() => {
        // the harness never posts a review successfully
      }}
    />
  </SessionProviders>,
);
