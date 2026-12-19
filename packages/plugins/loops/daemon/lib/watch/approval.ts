/**
 * APPROVAL IS THE ONLY WAY TO A SPAWN (probe-runner rule 1). A watch row is approved when the digest the owner approved is the
 * digest of the spec it holds NOW. `approvedWatch` is the one function that mints an `ApprovedWatch`, and the probe runner
 * takes nothing else, so no code path reaches a child process with a spec nobody approved. Pure.
 */
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { type CallerGovernance, cap, describeGrantRefusal } from '@ferretry/core-gate/contract';
import type { WatchSpec } from '../../../contract/index.ts';
import type { LoopCaller } from '../caller.ts';

declare const approvedBrand: unique symbol;

/** A spec whose digest the owner approved, with the ferret it runs as. Only {@link approvedWatch} makes one. */
export interface ApprovedWatch {
  readonly [approvedBrand]: true;
  readonly task: string;
  readonly spec: WatchSpec;
  readonly lead: FerretId;
}

/** The sha-256 of a spec: what `fy watch show` prints and `fy watch approve` must name. */
export const specDigest = (spec: WatchSpec): string => requestDigest(spec);

export interface ApprovalFacts {
  readonly task: string;
  readonly state: string;
  readonly spec: WatchSpec;
  readonly lead: string;
  readonly approvedDigest: string | null;
}

/** The watch as approved, or `undefined` when it is not active, was never approved, or was approved as another spec. */
export const approvedWatch = (row: ApprovalFacts): ApprovedWatch | undefined =>
  row.state === 'active' && row.approvedDigest !== null && row.approvedDigest === specDigest(row.spec)
    ? ({ task: row.task, spec: row.spec, lead: row.lead as FerretId } as ApprovedWatch)
    : undefined;

/** Who is asking, as the route knows it: the server-derived caller and what the owner's grants say about them. */
export interface Asker {
  readonly caller: LoopCaller;
  readonly governance: CallerGovernance | undefined;
}

export type Approval = { readonly allowed: true } | { readonly allowed: false; readonly why: string };

const CONFIGURE = cap('fleet', 'configure');
const TERMINAL = cap('terminal', 'use');

/**
 * THE ONE QUESTION "MAY THIS ASKER APPROVE THIS SPEC?", asked by BOTH `start` (to store an approval at once) and `/approve`. A
 * watch RUNS A COMMAND AS THE LEAD, so approving is at least what starting a ferret is (`fleet.configure`), and for a probe that
 * runs a command or reads a file in the lead's folder it is also what a terminal is (`terminal.use`). Only a person: a ferret
 * never approves, and no governance read is no approval (a missing answer fails closed). A start that is not approvable is stored
 * waiting, and a --limited device can make one, but it never runs.
 */
export const mayApprove = (asker: Asker, spec: WatchSpec): Approval => {
  if (asker.caller.kind !== 'owner') return { allowed: false, why: 'only the owner approves a watch' };
  const demands = spec.probe.kind === 'command' || spec.probe.kind === 'file' ? [CONFIGURE, TERMINAL] : [CONFIGURE];
  for (const demand of demands) {
    const decision = asker.governance?.decide(demand) ?? { allowed: false, refusal: 'undetermined' as const };
    if (!decision.allowed)
      return {
        allowed: false,
        why: describeGrantRefusal(demand, decision.refusal as Exclude<typeof decision.refusal, 'granted'>, 'fy'),
      };
  }
  return { allowed: true };
};
