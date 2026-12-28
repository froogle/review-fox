import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { fdnLayered } from '../testing/diagramFixtures';
import {
  commentFeed,
  CommentList,
  CommentMap,
  type FeedEvent,
  type FeedRun,
  type ReviewComment,
  type SessionMapView,
} from '../views';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'navy';
const FOLDER = 'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes';

const security: FeedRun = { id: 1, agentKey: 'security', status: 'working' };
const correctness: FeedRun = { id: 2, agentKey: 'correctness', status: 'working' };

const recorded = (
  over: Pick<ReviewComment, 'id' | 'runId' | 'file' | 'line' | 'severity' | 'title' | 'body'> &
    Partial<ReviewComment>,
): ReviewComment => ({
  agent:
    over.runId === security.id
      ? { key: 'security', name: 'Security' }
      : { key: 'correctness', name: 'Correctness' },
  endLine: null,
  suggestedFix: null,
  duplicate: false,
  source: { provider: 'claude', model: null, rules: [], runTokens: 'unknown' },
  ...over,
});

const badgeComment = recorded({
  id: 11,
  runId: correctness.id,
  file: `${FOLDER}/parcel_status_badge.rb`,
  line: 14,
  endLine: 18,
  severity: 'major',
  title: 'Unknown statuses fall through',
  body: '**Unknown statuses fall through**\n\nA status not in the case statement renders an empty badge.',
  suggestedFix: 'else\n  t(".unknown")',
});

const events: FeedEvent[] = [
  {
    type: 'comment',
    comment: recorded({
      id: 1,
      runId: security.id,
      file: `${FOLDER}/parcels.rb`,
      line: 42,
      severity: 'blocker',
      title: 'Parcel ids reach the query unchecked',
      body: '**Parcel ids reach the query unchecked**\n\nThe ids come from the request and go straight into `where`.',
    }),
  },
  { type: 'comment', comment: badgeComment },
  {
    type: 'comment',
    comment: recorded({
      id: 12,
      runId: correctness.id,
      file: `${FOLDER}/parcel_status_badge.rb`,
      line: 30,
      severity: 'minor',
      title: 'Colour picked twice',
      body: '**Colour picked twice**\n\nThe colour is worked out here and again in the template.',
    }),
  },
  { type: 'agent-ended', run: { ...security, status: 'done' } },
  {
    type: 'comment',
    comment: recorded({
      id: 13,
      runId: correctness.id,
      file: `${FOLDER}/parcels.rb`,
      line: 42,
      severity: 'blocker',
      title: 'Parcel ids reach the query unchecked',
      body: '**Parcel ids reach the query unchecked**\n\nSame as the earlier comment on this line.',
      duplicate: true,
    }),
  },
  {
    type: 'comment',
    comment: recorded({
      id: 14,
      runId: correctness.id,
      file: `${FOLDER}/inspection_codes.rb`,
      line: 7,
      severity: 'nit',
      title: 'Name the popover delay',
      body: '**Name the popover delay**\n\nThe 300 here is the popover delay in milliseconds.',
    }),
  },
  { type: 'agent-ended', run: { ...correctness, status: 'done' } },
];

const map: SessionMapView = {
  graph: fdnLayered,
  layout: { positions: {}, layers: {}, groups: {} },
  stale: false,
};

const feed = commentFeed([security, correctness]);
const toCome = [...events];
const replayNext = (): number => {
  const event = toCome.shift();
  if (event) feed.add(event);
  return toCome.length;
};

function show(): void {
  const root = document.querySelector('#root');
  if (!root) throw new Error('the harness page has no #root element');
  flushSync(() => {
    createRoot(root).render(
      <div className="parent-layout">
        <CommentList feed={feed} theme={theme} onOpenLocation={() => undefined} />
        <CommentMap map={map} comment={badgeComment} feed={feed} theme={theme} />
      </div>,
    );
  });
  Object.assign(window, { replayNext });
}

if (params.get('views') === 'none') show();
else void import('../views/views.css').then(show);
