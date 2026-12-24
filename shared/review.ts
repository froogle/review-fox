// Why Approve and Request changes are refused on the viewer's own PR: the server's 422 and the review
// form both say it.
export const OWN_PR_REFUSED = "GitHub doesn't allow approving or requesting changes on your own PR";

export const DRAFTS_CHANGED_SINCE_PREVIEW = 'The drafts changed since the preview; open it again';

export const NOTHING_TO_POST = 'Nothing to post yet: accept drafts, or write a summary.';

export const isEmptyReview = (review: {
  event: string;
  body: string;
  comments: readonly { body: string }[];
  followUps: number;
}): boolean =>
  review.event !== 'APPROVE' &&
  review.body.trim() === '' &&
  review.followUps === 0 &&
  review.comments.every((c) => c.body.trim() === '');

export const reviewBody = (summary: string, outsideDiff: string): string =>
  [
    summary.trim() === '' ? '' : summary,
    outsideDiff.trim() === '' ? '' : `**Comments outside the diff**\n\n${outsideDiff}`,
  ]
    .filter(Boolean)
    .join('\n\n');
