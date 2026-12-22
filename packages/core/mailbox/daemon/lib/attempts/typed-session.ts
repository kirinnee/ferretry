import type { FerretsApi, RecordedFamily } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { harnessFamily, type SendLedger, type SessionId } from '../../../contract/index.ts';
import { attemptRead } from './attempt-read.ts';
import { emptyIdle, idleFacts } from './idle-probe.ts';
import type { NativeSession } from './native-session.ts';
import type { NativeStore } from './native-store-view.ts';
import { attemptText, lastAttempt, type SendEntry } from './rules.ts';

/** Pane evidence never clears a native channel's unresolved reservation. Every observation has one whole deadline. */
export function typedSession(deps: {
  readonly ferret: SessionId;
  readonly ferrets: Pick<FerretsApi, 'get' | 'harness'>;
  readonly ledger: SendLedger;
  readonly store: Pick<NativeStore, 'snapshot'>;
  readonly clock: Pick<Clock, 'now' | 'after'>;
  readonly prepare: (entry: SendEntry) => Promise<{ readonly text: string; readonly matchWords: string }>;
}) {
  let family: RecordedFamily | undefined;
  const processIdentity = async () => {
    const answer = await attemptRead(async () => {
      const metadata = await deps.ferrets.get(deps.ferret);
      const bound = await deps.ferrets.harness?.(deps.ferret);
      const identity = await bound?.processIdentity?.();
      return { identity, family: metadata === undefined ? undefined : harnessFamily(metadata.harness) };
    }, deps.clock);
    family = answer?.identity === undefined ? undefined : answer.family;
    return answer?.identity;
  };
  const typed: NonNullable<ConstructorParameters<typeof NativeSession>[0]['typed']> = {
    // This is local durable reservation, like Main acceptance; await its write instead of abandoning it mid-commit.
    prepare: deps.prepare,
    idleBeforeHand: async (identity, candidates) =>
      (await attemptRead(async () => {
        const bound = await deps.ferrets.harness?.(deps.ferret);
        if (bound === undefined) return undefined;
        return await idleFacts(
          bound,
          identity,
          candidates
            .filter(entry => lastAttempt(entry)?.channel === 'typed')
            .map(entry => ({ sendId: entry.sendId, text: attemptText(entry) })),
          () => deps.clock.now(),
        );
      }, deps.clock)) ?? [],
    emptyIdle: async () =>
      await attemptRead(async () => {
        const entries = new Map((await deps.store.snapshot()).entries.map(entry => [entry.sendId, entry]));
        // A network queue is independent of this pane. Even an evicted native attempt's Main claim must survive.
        if (
          (await deps.ledger.list(deps.ferret)).some(
            row =>
              row.owner === 'tail' &&
              ['accepted', 'queued', 'unaccounted'].includes(row.fate) &&
              lastAttempt(entries.get(row.sendId) ?? { sendId: row.sendId, order: [], attempts: [] })?.channel !==
                'typed',
          )
        )
          return undefined;
        const bound = await deps.ferrets.harness?.(deps.ferret);
        const identity = await bound?.processIdentity?.();
        if (bound === undefined || identity === undefined) return undefined;
        return await emptyIdle(bound, identity, () => deps.clock.now());
      }, deps.clock),
    orderedTyped: () => family === 'claude',
  };
  return { typed, processIdentity };
}
