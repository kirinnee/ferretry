/**
 * APPROVAL IS THE ONLY WAY TO A SPAWN (probe-runner rule 1). A watch row is approved when the digest the owner approved is the
 * digest of the spec it holds NOW. `approvedWatch` is the one function that mints an `ApprovedWatch`, and the probe runner
 * takes nothing else, so no code path reaches a child process with a spec nobody approved. Pure.
 */
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { WatchSpec } from '../../../contract/index.ts';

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
