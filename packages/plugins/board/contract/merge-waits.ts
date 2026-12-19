import { type BoardRepoWait, prUrlParts } from './wire.ts';

/** `owner/name#12` for a PR URL; the URL itself when it is not a GitHub PR one. */
const shortPr = (url: string): string => {
  const pr = prUrlParts(url);
  return pr === null ? url : `${pr.repo}#${String(pr.number)}`;
};

/**
 * What a merge says when the project's repo order holds it back: one sentence that names each earlier PR it waits on
 * (`merge AtomiCloud/argon#12 first`), so a ferret or the owner knows what to do. `undefined` when nothing is held.
 * One place, so the ferret's `gh` and the owner's Merge bar say it the same way.
 */
export function repoWaitWords(waits: readonly Pick<BoardRepoWait, 'first'>[]): string | undefined {
  const first = [...new Set(waits.map(wait => shortPr(wait.first)))];
  if (first.length === 0) return undefined;
  return `Not yet: this pull request ships after ${first.join(', ')} (the project's repo order). Merge ${first.length === 1 ? 'that one' : 'those'} first.`;
}
