/**
 * What a person or a ferret may do to a watch (E12): start, approve, stop and read. The daemon decides authority from the
 * server-derived caller (never the body):
 *
 *  - START: anyone who may use the fleet. The watch is approved at once ONLY when {@link mayApprove} says the asker could approve
 *    it (a person holding fleet.configure, and terminal.use for a command or file probe); otherwise it is stored `pending` and
 *    never runs until `/approve`. A watch without an end gets {@link DEFAULT_WATCH_DAYS} days and says so; one that the wake limit
 *    stopped is started again only by a person;
 *  - APPROVE: the same {@link mayApprove}, naming the digest of the spec they read, and optionally a new wakes-a-day limit (part of
 *    what is approved);
 *  - STOP: the owner, the ferret that started it, or the lead it wakes;
 *  - SHOW: anyone who may use the fleet.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  costSentence,
  DEFAULT_MAX_WAKES_PER_DAY,
  DEFAULT_WATCH_DAYS,
  emptyStats,
  endDay,
  MAX_WATCHES,
  stopWatch,
  type WatchApproveRequest,
  type WatchRow,
  type WatchStartRequest,
  type WatchWakeEntry,
  windowState,
} from '../../../contract/index.ts';
import { callerKey, type LoopCaller } from '../caller.ts';
import { type Asker, approvalHolds, bindingDigest, mayApprove } from './approval.ts';
import type { GithubReader } from './probes.ts';
import type { WakeFile } from './wake-file.ts';
import { endFacts } from './window-end.ts';
import type { WatchRecord, WatchStore } from './store.ts';

const RECENT = 20;
/** The most active watches one pass of the owner's items reads. */
const RECENT_WATCHES = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const FILE_UNREADABLE = 'The wake count cannot be read or written: no ferret is woken.';

/** `Dec 24, 9:02 AM`, in the owner's zone: Pacific time (the owner's standing rule). */
const pacificDayTime = (ms: number): string =>
  `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms)} Pacific`;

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
  /** The wake file: each watch's limit, whether its end was filled in, and the wakes of the last 24 hours. */
  readonly wakes: WakeFile;
  /** What a turn of this ferret's model cost lately, in dollars, or `undefined` when Usage has no real figure (then the approval says "not known"). */
  readonly costPerWake?: (lead: FerretId) => Promise<number | undefined>;
  /** Told after a watch was approved or stopped by a request: the owner's item for it is looked at now, not at the next pass. */
  readonly changed?: (task: string) => void;
}

/** The limit to keep in the file: the default is kept as nothing, so it never touches a digest. */
const storedLimit = (limit: number | undefined): number | undefined =>
  limit === undefined || limit === DEFAULT_MAX_WAKES_PER_DAY ? undefined : limit;

export class WatchService {
  constructor(private readonly deps: WatchServiceDeps) {}

  async start(asker: Asker, requestId: string, task: string, request: WatchStartRequest): Promise<WatchRow> {
    const { caller } = asker;
    const asked = request.spec;
    if (asked.probe.kind === 'github' && this.deps.github === undefined)
      throw new ApiError(
        409,
        'a github probe waits for the pulls checks reader; use a command or http probe for now',
        'unsupported',
      );
    if ((await this.deps.store.countActive()) >= MAX_WATCHES)
      throw new ApiError(409, `this machine already holds ${String(MAX_WATCHES)} watches: stop one first`, 'full');
    const lead = await this.deps.resolveFerret(asked.wake);
    if (lead.kind === 'ambiguous') throw new ApiError(409, lead.message, 'ambiguous');
    if (lead.kind === 'unknown') throw new ApiError(404, `no ferret answers to "${asked.wake}"`, 'not-found');
    const now = this.deps.clock.now();
    const startedAt = this.deps.clock.nowMs();
    const before = await this.deps.store.get(task);
    if (before?.state === 'active')
      throw new ApiError(409, `${task} is already watched: stop that watch first`, 'exists');
    // A watch the wake limit stopped starts again only by a person's word: a ferret could otherwise wake itself without end. A file that
    // cannot be read keeps that restriction (unknown is not "not stopped").
    if (before !== undefined && caller.kind !== 'owner') {
      const stopped = await this.deps.wakes.read(task, before.generation, startedAt);
      if (!stopped.ok)
        throw new ApiError(
          503,
          'the wake count cannot be read now, so a ferret cannot start this watch again',
          'unavailable',
        );
      if (stopped.facts.entry.limitStopped !== undefined)
        throw new ApiError(
          403,
          `${task}'s watch was stopped by its limit of wakes a day: only the owner starts it again`,
          'forbidden',
        );
    }
    // No end is not allowed: a new watch without one runs DEFAULT_WATCH_DAYS days, and says so.
    const endFilled = asked.window === 'forever';
    const spec = endFilled
      ? { ...asked, window: { until: instantFromEpochMs(startedAt + DEFAULT_WATCH_DAYS * DAY_MS) } }
      : asked;
    // This start's generation is the one the store will give it (the row is never deleted, so the counter only goes up). If another
    // start slips in between, the stored approval simply does not match the stored generation and the watch waits for the owner.
    const generation = (before?.generation ?? 0) + 1;
    const limit = storedLimit(request.maxWakesPerDay);
    // The 24 hours belong to the TASK: a new start keeps the times of the wakes. With the budget used up it is refused, in one sentence.
    const begun = await this.deps.wakes.begin({ task, generation, nowMs: startedAt, limit, endFilled });
    if (!begun.ok) {
      if (begun.freeAt === undefined)
        throw new ApiError(503, 'the wake count cannot be written now: nothing was started', 'unavailable');
      throw new ApiError(
        409,
        `It used its ${String(begun.limit)} wakes in the last 24 hours. Start it after ${pacificDayTime(begun.freeAt)}, or with --max-wakes <more>.`,
        'budget-used',
      );
    }
    const folder = this.deps.folderOf(lead.id);
    const approving = folder !== undefined && mayApprove(asker, spec).allowed;
    const placed = await this.deps.store.start(callerKey(caller), requestId, {
      task,
      spec,
      stats: emptyStats(now),
      lead: lead.id,
      creator: callerKey(caller),
      approvedDigest: approving
        ? bindingDigest({ spec, lead: lead.id, folder, startedAt, generation, wakeLimit: limit })
        : null,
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
    // The binding is read ONCE: what is compared with the digest is what is committed (with the number sent), never read again after the
    // file is written. A folder that changes while the file is written therefore gives an approval that does not hold for the new folder.
    const compared = this.bindingOf(row, await this.entryOf(row));
    if (bindingDigest(compared) !== request.digest)
      throw new ApiError(409, 'the watch changed since you read it: read it again and approve that', 'stale');
    let digest = request.digest;
    if (request.maxWakesPerDay !== undefined) {
      // A limit he chose is part of what he approves, exactly the number he sent: it is written first (guarded by this start's generation),
      // and the approval is of the digest that holds THAT number, so a crash between the two leaves the watch waiting for a yes.
      const limit = storedLimit(request.maxWakesPerDay);
      const written = await this.deps.wakes.change(task, row.generation, this.deps.clock.nowMs(), entry => {
        const { limit: _old, ...rest } = entry;
        return limit === undefined ? rest : { ...rest, limit };
      });
      if (!written.ok)
        throw new ApiError(503, 'the wake count cannot be written now: nothing was approved', 'unavailable');
      digest = bindingDigest({ ...compared, wakeLimit: limit });
    }
    if ((await this.deps.store.approve('owner', requestId, task, digest, row.generation)) === 'stale')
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
      if (digest !== undefined && row.state === 'active' && (await this.digestOf(row)) !== digest)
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
  private async factsOf(row: WatchRecord) {
    const binding = this.bindingOf(row, await this.entryOf(row));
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
    const facts = await Promise.all((await this.deps.store.active(RECENT_WATCHES)).map(row => this.factsOf(row)));
    return facts.filter(each => each.approval === 'pending' && each.folder !== undefined);
  }

  /** One watch for the owner's items, or `undefined` when the task has none. */
  async facts(task: string) {
    const row = await this.deps.store.get(task);
    return row === undefined ? undefined : await this.factsOf(row);
  }

  /** Every watch the wake limit stopped (the mark in the wake file, on the start the row still is); `undefined` when the file cannot be read: unknown is not empty. */
  async limitStopped() {
    const listed = await this.deps.wakes.limitStopped();
    if (!listed.ok) return undefined;
    const found = await Promise.all(
      listed.marks.map(async mark => {
        const row = await this.deps.store.get(mark.task);
        return row !== undefined && row.generation === mark.generation && row.state !== 'active'
          ? { row, mark }
          : undefined;
      }),
    );
    return found.flatMap(each =>
      each === undefined
        ? []
        : [{ task: each.row.task, generation: each.mark.generation, limit: each.mark.limit, lead: each.row.lead }],
    );
  }

  /** The digest of what this watch is NOW: its command, lead, the lead's folder, its start and a limit that was changed. */
  private async digestOf(row: WatchRecord): Promise<string> {
    return bindingDigest(this.bindingOf(row, await this.entryOf(row)));
  }

  /** The wake file's entry of THIS start, or `undefined` when the file is missing, unreadable or holds none for it. */
  private async entryOf(row: WatchRecord): Promise<WatchWakeEntry | undefined> {
    const read = await this.deps.wakes.read(row.task, row.generation, this.deps.clock.nowMs());
    return read.ok ? read.facts.entry : undefined;
  }

  private bindingOf(row: WatchRecord, entry: WatchWakeEntry | undefined) {
    return {
      spec: row.spec,
      lead: row.lead,
      folder: this.deps.folderOf(row.lead as FerretId),
      startedAt: row.startedAt,
      generation: row.generation,
      wakeLimit: entry?.limit,
    };
  }

  private async read(task: string): Promise<WatchRow> {
    const row = await this.must(task);
    const nowMs = this.deps.clock.nowMs();
    const filed = await this.deps.wakes.read(task, row.generation, nowMs);
    const entry = filed.ok ? filed.facts.entry : undefined;
    const binding = this.bindingOf(row, entry);
    const digest = bindingDigest(binding);
    const limit = filed.ok ? filed.facts.limit : DEFAULT_MAX_WAKES_PER_DAY;
    const cost = await this.deps.costPerWake?.(row.lead as FerretId);
    const notes: string[] = [];
    if (entry?.endFilled === true && row.spec.window !== 'forever')
      notes.push(
        `No end was given, so it ends on ${endDay(row.spec.window.until)} (${String(DEFAULT_WATCH_DAYS)} days).`,
      );
    if (!filed.ok || this.deps.wakes.writeFailed(task)) notes.push(FILE_UNREADABLE);
    if (entry?.limitStopped !== undefined)
      notes.push(
        `Stopped: it used its ${String(entry.limitStopped.limit)} wakes in 24 hours. Only the owner starts it again.`,
      );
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
      recent: [...(await this.deps.store.recent(task, RECENT))],
      wakeLimit: limit,
      wakesInDay: filed.ok ? filed.facts.inDay : 0,
      sentence: costSentence(row.spec, row.spec.wake, limit, cost),
      ...(cost === undefined ? {} : { costPerWakeUsd: cost }),
      notes,
      ...(entry?.limitStopped === undefined
        ? {}
        : { limitStopped: { at: instantFromEpochMs(entry.limitStopped.at), limit: entry.limitStopped.limit } }),
    };
  }
}
