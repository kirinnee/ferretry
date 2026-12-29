import { createHash } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { MergeClaimsState } from '../../../contract/index.ts';
import type { MergeTarget, PushTarget } from './resolver.ts';

/** One immutable durable claim per ask and exact target. Damage refuses the dispatch. */

export const mergeIdentity = (target: MergeTarget): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        target.project,
        target.account,
        target.ferret,
        target.repo.toLowerCase(),
        target.number,
        target.headSha,
      ]),
    )
    .digest('hex');

/** Stands in the raise key of a question about this pull request, whoever asks it and at whatever head: how its questions are found. */
export const pullMark = (repo: string, number: number): string =>
  `${createHash('sha256')
    .update(`${repo.toLowerCase()}#${String(number)}`)
    .digest('hex')
    .slice(0, 24)}:`;

/** One direct push: the branch and the commits it moves between. The same push asked again is the same question. */
export const pushIdentity = (push: PushTarget): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        'push',
        push.project,
        push.account,
        push.ferret,
        push.repo.toLowerCase(),
        push.ref,
        push.oldSha,
        push.newSha,
      ]),
    )
    .digest('hex');

const claimKey = (identity: string, ask: string): string =>
  createHash('sha256')
    .update(JSON.stringify([identity, ask]))
    .digest('hex');

export class MergeClaims {
  constructor(private readonly state: StatePort) {}
  /** Whether this yes is on record as spent. Unreadable is `false`: the claim itself then refuses. */
  async claimed(identity: string, ask: string): Promise<boolean> {
    const read = await this.state.read(MergeClaimsState, claimKey(identity, ask)).catch(() => undefined);
    return read?.ok === true && read.value !== undefined;
  }

  async claim(identity: string, ask: string): Promise<boolean> {
    const key = claimKey(identity, ask);
    let won = false;
    const result = await this.state.update(
      MergeClaimsState,
      current => {
        if (current !== undefined) return current;
        won = true;
        return { format: 1 as const, key };
      },
      key,
    );
    return result.ok && won;
  }
}
