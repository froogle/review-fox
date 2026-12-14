import { errorMessage } from '../../shared/errors';
import type { JsonObject } from '../infra/json';
import { ghArray, ghErrorText, ghObject, ghPath, ghString, type GraphQl } from './ghJson';
import {
  GhPostError,
  type PostedReviewIds,
  type RepoName,
  type ReviewPayload,
  type ReviewThreadInput,
} from './github';

const PULL_REQUEST_ID = `query PullRequestId($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
}`;
const CREATE_REVIEW = `mutation CreateReview($input: AddPullRequestReviewInput!) {
  addPullRequestReview(input: $input) { pullRequestReview { id } }
}`;
const ADD_THREAD = `mutation AddThread($input: AddPullRequestReviewThreadInput!) {
  addPullRequestReviewThread(input: $input) { thread { comments(first: 1) { nodes { fullDatabaseId } } } }
}`;
const ADD_REPLY = `mutation AddReply($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { fullDatabaseId } }
}`;
const SUBMIT_REVIEW = `mutation SubmitReview($input: SubmitPullRequestReviewInput!) {
  submitPullRequestReview(input: $input) { pullRequestReview { fullDatabaseId url } }
}`;
const DELETE_REVIEW = `mutation DeleteReview($input: DeletePullRequestReviewInput!) {
  deletePullRequestReview(input: $input) { clientMutationId }
}`;

const threadInput = (pullRequestReviewId: string, t: ReviewThreadInput) => ({
  pullRequestReviewId,
  path: t.path,
  line: t.line,
  side: 'RIGHT',
  ...(t.startLine !== t.line && { startLine: t.startLine, startSide: 'RIGHT' }),
  body: t.body,
});

// Posting as a pending review (ADR 0003): create it with no event (so it stays pending), add each
// thread in order, then each reply in its existing thread (a reply publishes with the review),
// then submit it with the event and body. Threads are never resolved. Only a review this call created is
// ever deleted: if the user already has a pending review on the PR, the create fails and theirs
// stays as it is.
export async function postPendingReview(
  graphql: GraphQl,
  { owner, name }: RepoName,
  number: number,
  review: ReviewPayload,
): Promise<PostedReviewIds> {
  let created: JsonObject;
  try {
    const found = await graphql(PULL_REQUEST_ID, { owner, name, number });
    const pullRequestId = ghString(ghPath(found, 'repository', 'pullRequest'), 'id');
    created = await graphql(CREATE_REVIEW, {
      input: { pullRequestId, commitOID: review.commitSha },
    });
  } catch (e) {
    throw new GhPostError(ghErrorText(e));
  }
  let reviewId: string;
  try {
    reviewId = ghString(ghPath(created, 'addPullRequestReview', 'pullRequestReview'), 'id');
  } catch (e) {
    throw new GhPostError(`${errorMessage(e)} (a pending review may have been left on GitHub)`);
  }
  try {
    const comments: { id: string }[] = [];
    for (const thread of review.threads) {
      // One at a time: the ids come back in order, and the first failure stops the post.
      const added = await graphql(ADD_THREAD, { input: threadInput(reviewId, thread) });
      const nodes = ghPath(added, 'addPullRequestReviewThread', 'thread', 'comments')['nodes'];
      const first = ghObject(ghArray(nodes)[0]);
      comments.push({ id: ghString(first, 'fullDatabaseId') });
    }
    const replies: { id: string }[] = [];
    for (const { threadNodeId, body } of review.replies) {
      const added = await graphql(ADD_REPLY, {
        input: { pullRequestReviewId: reviewId, pullRequestReviewThreadId: threadNodeId, body },
      });
      const comment = ghPath(added, 'addPullRequestReviewThreadReply', 'comment');
      replies.push({ id: ghString(comment, 'fullDatabaseId') });
    }
    const submitted = await graphql(SUBMIT_REVIEW, {
      input: { pullRequestReviewId: reviewId, event: review.event, body: review.body },
    });
    const posted = ghPath(submitted, 'submitPullRequestReview', 'pullRequestReview');
    return {
      id: ghString(posted, 'fullDatabaseId'),
      url: ghString(posted, 'url'),
      comments,
      replies,
    };
  } catch (e) {
    const message = ghErrorText(e);
    try {
      await graphql(DELETE_REVIEW, { input: { pullRequestReviewId: reviewId } });
    } catch (deleteError) {
      throw new GhPostError(
        `${message} (the review could not be removed and may still be on GitHub, pending or submitted: ${ghErrorText(deleteError)})`,
      );
    }
    throw new GhPostError(message);
  }
}
