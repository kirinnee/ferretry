/**
 * Which GitHub writes can merge, or queue a merge. One answer for every caller: a ferret's `gh`, a person's `gh`, the
 * account seam's `api()` and its `gh` guard all ask it, so no path to GitHub is looser than another.
 */

/**
 * A segment or name with `merge` in it (`merge`, `merges`, `merge-async`, `auto_merge`, `merge_queue`, …) or one that
 * queues. Wide on purpose: the one resource a merge may be written to is named exactly, and every other write that looks
 * like a merge is refused.
 */
const MERGE_SHAPED = /merge|queue/iu;
/** The GraphQL mutations that merge, auto-merge or enqueue. */
const MERGE_MUTATION = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b/iu;

/** Whether a REST resource (no query, decoded) is merge-shaped: judged past `repos/{owner}/{name}/`, so a repository NAMED merge-tool is not one. */
export const mergeShaped = (resource: string): boolean =>
  MERGE_SHAPED.test(resource.replace(/^repos\/[^/]+\/[^/]+(?:\/|$)/iu, ''));

/** Whether text carries a merging GraphQL mutation. */
export const mergeMutation = (text: string): boolean => MERGE_MUTATION.test(text);

/** The one GraphQL write that joins a merge queue: fixed text, so no caller can change what it asks for. */
export const ENQUEUE_MUTATION = `mutation Enqueue($id: ID!, $sha: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $sha }) {
    mergeQueueEntry { position state }
  }
}`;

/** The one REST resource a merge is written to: `PUT repos/{owner}/{name}/pulls/{n}/merge`. */
export const SYNC_MERGE = /^repos\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pulls\/(0*[1-9][0-9]*)\/merge$/iu;
