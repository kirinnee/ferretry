/**
 * What a person or a ferret may do to a watch (E12): start, approve, stop and read. The daemon decides authority from the
 * server-derived caller (never the body):
 *
 *  - START: the owner (approved at once: they wrote or read it) or a ferret (stored `pending`, never run until the owner approves);
 *  - APPROVE: the owner only, naming the digest of the spec they read;
 *  - STOP: the owner, the ferret that started it, or the lead it wakes;
 *  - SHOW: anyone who may use the fleet.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import {
  emptyStats,
  MAX_WATCHES,
  stopWatch,
  type WatchApproveRequest,
  type WatchRow,
  type WatchStartRequest,
  windowState,
} from '../../../contract/index.ts';
import { callerKey, type LoopCaller } from '../caller.ts';
import { specDigest } from './approval.ts';
import type { GithubReader } from './probes.ts';
import type { WatchRecord, WatchStore } from './store.ts';

const RECENT = 20;

export interface WatchServiceDeps {
  readonly store: WatchStore;
  readonly clock: Clock;
  readonly github: GithubReader | undefined;
  /** An id or a name (`:aniya`) as Ferrets addresses it. */
  readonly resolveFerret: (
    reference: string,
  ) => Promise<
    | { readonly kind: 'ferret'; readonly id: FerretId }
    | { readonly kind: 'ambiguous'; readonly message: string }
    | { readonly kind: 'unknown' }
  >;
  /** Kills the probe in flight for a stopped watch. */
  readonly abort: (task: string) => void;
}

export class WatchService {
  constructor(private readonly deps: WatchServiceDeps) {}

  async start(caller: LoopCaller, requestId: string, task: string, request: WatchStartRequest): Promise<WatchRow> {
    const { spec } = request;
    if (spec.probe.kind === 'github' && this.deps.github === undefined)
      throw new ApiError(
        409,
        'a github probe waits for the pulls checks reader; use a command or http probe for now',
        'unsupported',
      );
    if ((await this.deps.store.countActive()) >= MAX_WATCHES)
      throw new ApiError(409, `this machine already holds ${String(MAX_WATCHES)} watches: stop one first`, 'full');
    const lead = await this.deps.resolveFerret(spec.wake);
    if (lead.kind === 'ambiguous') throw new ApiError(409, lead.message, 'ambiguous');
    if (lead.kind === 'unknown') throw new ApiError(404, `no ferret answers to "${spec.wake}"`, 'not-found');
    const now = this.deps.clock.now();
    const owner = caller.kind === 'owner';
    const placed = await this.deps.store.start(callerKey(caller), requestId, {
      task,
      spec,
      stats: emptyStats(now),
      lead: lead.id,
      creator: callerKey(caller),
      approvedDigest: owner ? specDigest(spec) : null,
      approvedBy: owner ? 'owner' : null,
      startedAt: this.deps.clock.nowMs(),
    });
    if (placed === 'exists') throw new ApiError(409, `${task} is already watched: stop that watch first`, 'exists');
    return await this.read(task);
  }

  async approve(caller: LoopCaller, requestId: string, task: string, request: WatchApproveRequest): Promise<WatchRow> {
    if (caller.kind !== 'owner') throw new ApiError(403, 'only the owner approves a watch', 'forbidden');
    const row = await this.must(task);
    if (row.state !== 'active') throw new ApiError(409, `${task}'s watch is not running`, 'stale');
    if (specDigest(row.spec) !== request.digest)
      throw new ApiError(409, 'the watch changed since you read it: read it again and approve that', 'stale');
    if ((await this.deps.store.approve('owner', requestId, task, request.digest)) === 'stale')
      throw new ApiError(409, `${task}'s watch is not running`, 'stale');
    return await this.read(task);
  }

  async stop(caller: LoopCaller, task: string): Promise<WatchRow> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const row = await this.must(task);
      const who = callerKey(caller);
      if (caller.kind !== 'owner' && who !== row.creator && who !== row.lead)
        throw new ApiError(
          403,
          'only the owner, the ferret that started a watch or the lead it wakes may stop it',
          'forbidden',
        );
      if (row.state !== 'active') return await this.read(task);
      const done = await this.deps.store.finish(
        task,
        row.stats,
        'stopped',
        stopWatch(row.stats, this.deps.clock.now()),
      );
      this.deps.abort(task);
      if (done === 'done') break;
    }
    return await this.read(task);
  }

  async show(task: string): Promise<WatchRow> {
    return await this.read(task);
  }

  private async must(task: string): Promise<WatchRecord> {
    const row = await this.deps.store.get(task);
    if (row === undefined) throw new ApiError(404, `${task} has no watch`, 'not-found');
    return row;
  }

  private async read(task: string): Promise<WatchRow> {
    const row = await this.must(task);
    const digest = specDigest(row.spec);
    return {
      task: row.task,
      state: row.state,
      approval: row.approvedDigest === digest ? 'approved' : 'pending',
      digest,
      lead: row.lead,
      creator: row.creator,
      spec: row.spec,
      stats: row.stats,
      brokenReported: row.brokenReported,
      window: windowState(row.spec, this.deps.clock.now(), row.stats),
      recent: [...(await this.deps.store.recent(task, RECENT))],
    };
  }
}
