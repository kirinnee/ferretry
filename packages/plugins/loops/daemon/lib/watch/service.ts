/**
 * What a person or a ferret may do to a watch (E12): start, approve, stop and read. The daemon decides authority from the
 * server-derived caller (never the body):
 *
 *  - START: anyone who may use the fleet. The watch is approved at once ONLY when {@link mayApprove} says the asker could approve
 *    it (a person holding fleet.configure, and terminal.use for a command or file probe); otherwise it is stored `pending` and
 *    never runs until `/approve`;
 *  - APPROVE: the same {@link mayApprove}, naming the digest of the spec they read;
 *  - HEARD: the owner, or the lead it wakes: what was told is forgotten, nothing else;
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
import { type Asker, approvalHolds, bindingDigest, mayApprove } from './approval.ts';
import type { GithubReader } from './probes.ts';
import { endFacts } from './window-end.ts';
import { DAY_MS } from './step.ts';
import type { WatchRecord, WatchStore } from './store.ts';

const RECENT = 20;
/** The most active watches one pass of the owner's items reads. */
const RECENT_WATCHES = 200;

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
  /** The folder a lead's probes run in, or `undefined` when it cannot be read: part of what an approval is bound to. */
  readonly folderOf: (lead: FerretId) => string | undefined;
  /** Kills the probe in flight for a stopped watch. */
  readonly abort: (task: string) => void;
  /** Told once a watch was stored as started (never for a refused or replayed start). */
  readonly started: (task: string) => void;
  /** Told after a watch was approved or stopped by a request: the owner's item for it is looked at now, not at the next pass. */
  readonly changed?: (task: string) => void;
  /** How the Board says the task ended (`undefined`: not ended, or the Board cannot be read): a watch ends with its task, so none starts on one that is over. */
  readonly taskEnd?: (task: string) => Promise<'dropped' | 'done' | 'superseded' | 'rests' | undefined>;
}

export class WatchService {
  constructor(private readonly deps: WatchServiceDeps) {}

  async start(asker: Asker, requestId: string, task: string, request: WatchStartRequest): Promise<WatchRow> {
    const { caller } = asker;
    const { spec } = request;
    if (spec.probe.kind === 'github' && this.deps.github === undefined)
      throw new ApiError(
        409,
        'a github probe waits for the pulls checks reader; use a command or http probe for now',
        'unsupported',
      );
    // A watch ends with its task: one started on a task that is already over would say "active" and die unheard. A Board that cannot be read starts it as before.
    const over = await this.deps.taskEnd?.(task).catch(() => undefined);
    if (over !== undefined && over !== 'rests')
      throw new ApiError(
        409,
        `${task} ${over === 'done' ? 'is done' : `was ${over}`}, and a watch ends with its task: start it on a task that is still open.`,
        'task-ended',
      );
    if ((await this.deps.store.countActive()) >= MAX_WATCHES)
      throw new ApiError(409, `this machine already holds ${String(MAX_WATCHES)} watches: stop one first`, 'full');
    const lead = await this.deps.resolveFerret(spec.wake);
    if (lead.kind === 'ambiguous') throw new ApiError(409, lead.message, 'ambiguous');
    if (lead.kind === 'unknown') throw new ApiError(404, `no ferret answers to "${spec.wake}"`, 'not-found');
    const now = this.deps.clock.now();
    const startedAt = this.deps.clock.nowMs();
    // This start's generation is the one the store will give it (the row is never deleted, so the counter only goes up). If another
    // start slips in between, the stored approval simply does not match the stored generation and the watch waits for the owner.
    const generation = ((await this.deps.store.get(task))?.generation ?? 0) + 1;
    const folder = this.deps.folderOf(lead.id);
    const approving = folder !== undefined && mayApprove(asker, spec).allowed;
    const placed = await this.deps.store.start(callerKey(caller), requestId, {
      task,
      spec,
      stats: emptyStats(now),
      lead: lead.id,
      creator: callerKey(caller),
      approvedDigest: approving ? bindingDigest({ spec, lead: lead.id, folder, startedAt, generation }) : null,
      approvedBy: approving ? 'owner' : null,
      startedAt,
    });
    if (placed === 'exists') throw new ApiError(409, `${task} is already watched: stop that watch first`, 'exists');
    this.deps.started(task);
    this.deps.changed?.(task);
    return await this.read(task);
  }

  async approve(asker: Asker, requestId: string, task: string, request: WatchApproveRequest): Promise<WatchRow> {
    const row = await this.must(task);
    const approval = mayApprove(asker, row.spec);
    if (!approval.allowed) throw new ApiError(403, approval.why, 'forbidden');
    if (row.state !== 'active') throw new ApiError(409, `${task}'s watch is not running`, 'stale');
    // The digest binds the command, the lead, the lead's folder and this start: anything that moved since the owner read it is a new thing to approve.
    if (this.deps.folderOf(row.lead as FerretId) === undefined)
      throw new ApiError(
        409,
        "the lead's folder cannot be read now, so there is nothing to approve: nothing runs until it can be read",
        'unavailable',
      );
    if (this.digestOf(row) !== request.digest)
      throw new ApiError(409, 'the watch changed since you read it: read it again and approve that', 'stale');
    if ((await this.deps.store.approve('owner', requestId, task, request.digest, row.generation)) === 'stale')
      throw new ApiError(409, `${task}'s watch is not running`, 'stale');
    this.deps.changed?.(task);
    return await this.read(task);
  }

  /**
   * Stops the watch. A caller that names the `digest` it was shown (the owner's card) stops only THAT start of the watch: a card that
   * is out of date is refused (409) and reads again, so it can never dispose of another instance.
   */
  async stop(caller: LoopCaller, task: string, digest?: string): Promise<WatchRow> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const row = await this.must(task);
      if (digest !== undefined && row.state === 'active' && this.digestOf(row) !== digest)
        throw new ApiError(409, 'the watch changed since you read it: read it again', 'stale');
      const who = callerKey(caller);
      if (caller.kind !== 'owner' && who !== row.creator && who !== row.lead)
        throw new ApiError(
          403,
          'only the owner, the ferret that started a watch or the lead it wakes may stop it',
          'forbidden',
        );
      if (row.state !== 'active') return await this.read(task);
      const now = this.deps.clock.now();
      const stopped = stopWatch(row.stats, now);
      // How it ended goes with the stop (E14): the board finishes the watch task, and the lead is told unless the lead stopped it.
      const facts = endFacts(row.spec, now, stopped);
      const end = facts === undefined ? undefined : { facts, lead: row.lead, notify: who !== row.lead, at: now };
      const done = await this.deps.store.finish(task, row, 'stopped', stopped, end);
      this.deps.abort(task);
      if (done === 'done') break;
    }
    this.deps.changed?.(task);
    return await this.read(task);
  }

  /**
   * "I cured it, tell me again": the lead it wakes, or the owner, says that what was told is dealt with, so the next check that finds
   * something is heard at once and not once a day. It only forgets what was told: it checks nothing, and changes no command, no approval
   * and no end of the watch.
   */
  async heard(caller: LoopCaller, requestId: string, task: string): Promise<WatchRow> {
    const row = await this.must(task);
    const who = callerKey(caller);
    if (caller.kind !== 'owner' && who !== row.lead)
      throw new ApiError(403, 'only the lead a watch wakes, or the owner, may say that it was heard', 'forbidden');
    if (row.state !== 'active' || (await this.deps.store.heard(who, requestId, row)) === 'stale')
      throw new ApiError(409, `${task}'s watch is not running`, 'stale');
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

  /**
   * Is this start approved, as the row SHOWS it? The approval that runs a probe needs the lead's folder (it is part of what he
   * approved); when the folder cannot be read now nothing can be compared, but a stored approval of THIS start (a new start clears it)
   * is still his yes: it is shown as approved, and the folder line says nothing runs until the folder can be read. `approvalHolds`
   * stays the rule for RUNNING.
   */
  private shownApproval(row: WatchRecord, binding: ReturnType<WatchService['bindingOf']>): boolean {
    if (approvalHolds({ ...binding, task: row.task, state: row.state, approvedDigest: row.approvedDigest }))
      return true;
    return row.state === 'active' && binding.folder === undefined && row.approvedDigest !== null;
  }

  /** What the owner's items need of a watch (no checks read): its state, whether its approval stands, the digest to approve. */
  private factsOf(row: WatchRecord) {
    const binding = this.bindingOf(row);
    return {
      task: row.task,
      state: row.state,
      approval: this.shownApproval(row, binding) ? ('approved' as const) : ('pending' as const),
      digest: bindingDigest(binding),
      /** `undefined`: the lead's folder cannot be read now (a third state beside "the one approved" and "another one"). */
      folder: binding.folder,
      lead: row.lead,
      creator: row.creator,
    };
  }

  /**
   * Every ACTIVE watch whose approval does not stand now and whose lead's folder CAN be read: what the owner is asked about. A folder
   * that cannot be read is neither the approved one nor another one: nothing runs, nobody is asked, and an approval he gave stays.
   */
  async waiting() {
    return (await this.deps.store.active(RECENT_WATCHES))
      .map(row => this.factsOf(row))
      .filter(facts => facts.approval === 'pending' && facts.folder !== undefined);
  }

  /** One watch for the owner's items, or `undefined` when the task has none. */
  async facts(task: string) {
    const row = await this.deps.store.get(task);
    return row === undefined ? undefined : this.factsOf(row);
  }

  /** The digest of what this watch is NOW: its command, lead, the lead's folder and its start. */
  private digestOf(row: WatchRecord): string {
    return bindingDigest(this.bindingOf(row));
  }

  private bindingOf(row: WatchRecord) {
    return {
      spec: row.spec,
      lead: row.lead,
      folder: this.deps.folderOf(row.lead as FerretId),
      startedAt: row.startedAt,
      generation: row.generation,
    };
  }

  private async read(task: string): Promise<WatchRow> {
    const row = await this.must(task);
    const binding = this.bindingOf(row);
    const digest = bindingDigest(binding);
    return {
      task: row.task,
      state: row.state,
      approval: this.shownApproval(row, binding) ? 'approved' : 'pending',
      digest,
      folder: binding.folder,
      lead: row.lead,
      creator: row.creator,
      spec: row.spec,
      stats: row.stats,
      brokenReported: row.brokenReported,
      window: windowState(row.spec, this.deps.clock.now(), row.stats),
      messagesToday: (await this.deps.store.messages(task, this.deps.clock.nowMs() - DAY_MS)).told,
      recent: [...(await this.deps.store.recent(task, RECENT))],
    };
  }
}
