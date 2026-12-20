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

export class MergeClaims {
  constructor(private readonly state: StatePort) {}
  async claim(identity: string, ask: string): Promise<boolean> {
    const key = createHash('sha256')
      .update(JSON.stringify([identity, ask]))
      .digest('hex');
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
