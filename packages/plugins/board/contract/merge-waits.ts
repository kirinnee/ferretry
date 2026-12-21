import { type BoardMergeWait, type BoardRepoWait, prUrlParts } from './wire.ts';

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

/**
 * What a merge says when the Board's task waits hold it back (a `stack-after` on the task below it in a stack, a
 * dependency outside its unit, a clash that claimed first): one sentence that names each held task, the task it waits on and
 * the kind of wait. `undefined` when nothing is held.
 */
export function taskWaitWords(waits: readonly Pick<BoardMergeWait, 'card' | 'on' | 'until'>[]): string | undefined {
  const held = [...new Set(waits.map(wait => `${wait.card.id} waits on ${wait.on.id} (${wait.until})`))];
  if (held.length === 0) return undefined;
  return `Not yet: the board holds this pull request: ${held.join(', ')}. It merges once ${held.length === 1 ? 'that wait is' : 'those waits are'} freed.`;
}

/**
 * Everything the board's merge gate holds a PR for: its task waits AND its repo waits, said once. One reader of the
 * gate's two lists, so a merge path cannot read one and miss the other. `undefined` when nothing holds it.
 */
export function mergeHoldWords(gate: {
  readonly waits: readonly BoardMergeWait[];
  readonly repoWaits: readonly BoardRepoWait[];
}): string | undefined {
  const words = [taskWaitWords(gate.waits), repoWaitWords(gate.repoWaits)].filter(each => each !== undefined);
  return words.length === 0 ? undefined : words.join(' ');
}
