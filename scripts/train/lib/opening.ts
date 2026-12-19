/** The durable identity of a published train while its PR creation is uncertain. Pure data constructors. */
import type { OpenTrainPr } from '../ports.ts';
import { trainBranch, trainTitle } from './manifest.ts';
import type { CutterState, TrainKind, TrainRecord } from './types.ts';

export function openingRecord(
  n: number,
  kind: TrainKind,
  built: Pick<TrainRecord, 'baseSha' | 'headSha' | 'members'>,
  at: string,
): TrainRecord {
  return {
    n,
    kind,
    prNumber: 0,
    prUrl: '',
    baseSha: built.baseSha,
    headSha: built.headSha,
    members: built.members,
    cutAt: at,
    pushedAt: at,
    phase: 'testing',
    infraReruns: 0,
    fixes: [],
    ejected: [],
    rounds: {},
  };
}

export function openingInput(pending: NonNullable<CutterState['opening']>, base: string): OpenTrainPr {
  const { train } = pending;
  return {
    branch: trainBranch(train.n),
    headSha: train.headSha,
    base,
    title: trainTitle(train.n, train.members),
    body: pending.body,
  };
}

export function confirmedOpening(
  state: CutterState,
  pending: NonNullable<CutterState['opening']>,
  opened: { readonly number: number; readonly url: string },
): Partial<CutterState> {
  const { train } = pending;
  return {
    lastN: train.n,
    opening: undefined,
    current: { ...train, prNumber: opened.number, prUrl: opened.url },
    reviewHoldSince: undefined,
    followOn: ['night', 'follow-on'].includes(train.kind) ? state.followOn : false,
    ...(pending.nightKey === undefined ? {} : { lastNightKey: pending.nightKey }),
  };
}
