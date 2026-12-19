import type { PullAddress } from './client.ts';

/** What a `pulls.changed` event says (see the event's contract): the project, and when known the repository and PRs that moved. */
export interface ChangedPayload {
  readonly project: string;
  readonly repo?: string | undefined;
  readonly numbers?: readonly number[] | undefined;
}

/**
 * Whether a change the daemon saw is about THIS pull request, so its page reads again. An event naming no repository means
 * anything of the project may have moved; one naming a repository and PR numbers moves only those PRs' pages.
 */
export function changesThisPull(payload: ChangedPayload, address: PullAddress): boolean {
  if (payload.project !== address.project) return false;
  if (payload.repo !== undefined && payload.repo.toLowerCase() !== `${address.owner}/${address.name}`.toLowerCase())
    return false;
  return payload.numbers === undefined || payload.numbers.includes(address.number);
}
