/**
 * What a person or a ferret may do to a watch (E12): start, approve, stop and read. The daemon decides authority from the
 * server-derived caller (never the body):
 *
 *  - START: a watch SIMPLY STARTS, nobody is asked. A person holding fleet.configure (and terminal.use for a command or file probe) starts one on any task (one who
 *    does not hold them makes a watch that waits and never runs: the old yes, kept for the next piece); a
 *    ferret starts one that wakes and runs as ITSELF, on a task of its own or of a ferret below it (see {@link WatchService.refusalFor}): it runs with that ferret's
 *    folder and rights, never another's. Anyone else is refused in one sentence, and nothing is stored waiting;
 *  - APPROVE: only an older watch that still waits (stored before a watch simply started) is approved here, by the same {@link mayApprove};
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
import { BARRED } from '../../../contract/watch-wire.ts';
import { type Asker, approvalHolds, bindingDigest, GH_HINT, mayApprove, namesGh } from './approval.ts';
import type { WatchSpec } from '../../../contract/index.ts';
import type { GithubReader } from './probes.ts';
import { endFacts } from './window-end.ts';
import { restartLine, wakeMessage } from './wake.ts';
import { DAY_MS } from './step.ts';
import type { WatchRecord, WatchStore } from './store.ts';

/** What an older watch that waited for a yes is told when it is retired: its command is named so the ferret can start it again. */
const retiredWords = (task: string, spec: WatchSpec): string =>
  wakeMessage(
    task,
    `it waited for a yes that never came, so it did not run, and it is stopped now. Start it again if you still need it (it then starts at once, and your own runtime asks as for any command): ${restartLine(task, spec)}`,
  );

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
  /**
   * Whether the person's own setting lets a look at GitHub run: `free` only then (a look through Ferretry's linked account needs no shell, so nothing else of
   * the ferret's mode is the question), `ask` for a setting that asks or is off, `unknown` for one that cannot be read. Only a github probe is asked.
   */
  readonly leadMode: (lead: FerretId, spec: WatchSpec) => Promise<'free' | 'ask' | 'unknown'>;
  /**
   * Whether this task is the ferret's own or a ferret BELOW it has it (the Board's rule for who may move it: the task's owner or its assignee, or one of the
   * ferrets it started, however far down). A Board that cannot be read is no.
   */
  readonly taskIsOwnedBy: (task: string, ferret: FerretId) => Promise<boolean>;
  /**
   * Whether the lead's runtime has WALLS the check runs outside of (Codex on Auto; see `leadWallsOf`). Such a ferret's watch does not simply start yet: it waits, and the
   * owner is asked as ever, until the check runs inside the same walls or the owner is asked once in true words at the start. Absent: no walls.
   */
  readonly walled?: (lead: FerretId) => Promise<'walls' | 'open' | 'unknown'>;
  /** Tells a ferret one line once (the same road a watch's wake goes): `false` when it could not be sent. */
  readonly tell?: (lead: FerretId, sendId: string, message: string) => Promise<boolean>;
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
    // A target that can NEVER be read is refused here, in one sentence, and nobody is asked: a yes to it would never work.
    if (spec.probe.kind === 'github') {
      const never = await this.deps.github?.refusal?.(spec.probe.target, lead.id).catch(() => undefined);
      if (never !== undefined) throw new ApiError(409, never, 'unreadable');
    }
    const now = this.deps.clock.now();
    const startedAt = this.deps.clock.nowMs();
    // This start's generation is the one the store will give it (the row is never deleted, so the counter only goes up). If another
    // start slips in between, the stored approval simply does not match the stored generation and the watch waits for the owner.
    const earlier = await this.deps.store.get(task);
    const generation = (earlier?.generation ?? 0) + 1;
    const folder = this.deps.folderOf(lead.id);
    // NOBODY IS ASKED: a start is made or refused in one sentence, never stored waiting. The same binding digest as ever stands for it, so a spawn still goes
    // through `approvedWatch` and nowhere else.
    let approvedBy: 'owner' | 'self' | null = null;
    if (caller.kind === 'owner') {
      // A person who holds the rights starts it at once. One who does not (a device that may only look, grants that cannot be read) or whose lead's folder
      // cannot be read makes a watch that is stored WAITING and never runs: this stays until the older yes (the `approve` route) goes out in the next piece.
      if (folder !== undefined && mayApprove(asker, spec).allowed) approvedBy = 'owner';
    } else {
      if (folder === undefined)
        throw new ApiError(409, "the lead's folder cannot be read now, so no watch can start on it", 'unavailable');
      // Only a person's stop or refusal bars a ferret: a row an older build barred when a mode changed is not that.
      const barred =
        earlier?.approvedBy === BARRED &&
        !(await this.deps.store.withdrawnGenerations(task)).includes(earlier.generation);
      const refusal = await this.refusalFor(caller.ferret, lead.id, task, spec, barred);
      if (refusal !== undefined) throw new ApiError(403, refusal, 'forbidden');
      // A runtime with walls keeps the question of today (stored waiting, the owner asked) until the check runs inside the same walls.
      approvedBy =
        ((await this.deps.walled?.(lead.id).catch(() => 'unknown' as const)) ?? 'open') === 'open' ? 'self' : null;
    }
    const placed = await this.deps.store.start(callerKey(caller), requestId, {
      task,
      spec,
      stats: emptyStats(now),
      lead: lead.id,
      creator: callerKey(caller),
      approvedDigest:
        approvedBy === null
          ? null
          : bindingDigest({ spec, lead: lead.id, folder: folder as string, startedAt, generation }),
      approvedBy,
      startedAt,
    });
    if (placed === 'exists') throw new ApiError(409, `${task} is already watched: stop that watch first`, 'exists');
    this.deps.started(task);
    this.deps.changed?.(task);
    return await this.read(task);
  }

  /**
   * WHY A FERRET MAY NOT START THIS WATCH, in one sentence, or `undefined` when it may. A watch is of the ferret that starts it: it wakes that ferret and
   * runs with that ferret's folder and rights (a ferret does no more through a watch than it does by itself, and a command it may not run unasked is
   * asked by ITS runtime when it types `fy watch start`, not by us). So: the one it wakes is the starter; the task is the starter's own or a ferret
   * below it has it; a person did not stop the watch of this task (only a person starts it again); a look through the person's GitHub account is one the person
   * allows, on the project's own repository. No count, no length of time, no `gh` in the words: the check runs with a closed GitHub login whatever the words say.
   */
  private async refusalFor(
    starter: string,
    lead: FerretId,
    task: string,
    spec: WatchSpec,
    barred: boolean,
  ): Promise<string | undefined> {
    if (starter !== lead)
      return 'a watch runs as the ferret it wakes: start it from that ferret (wake yourself), or ask the owner to start one for another';
    if (barred) return `the owner stopped the watch of ${task}: only the owner starts it again`;
    if (!(await this.deps.taskIsOwnedBy(task, lead).catch(() => false)))
      return `${task} is not a task of yours or of a ferret below you, so you cannot start a watch on it`;
    if (spec.probe.kind === 'github') {
      if (!(await this.deps.github?.own?.(spec.probe.target, lead).catch(() => false)))
        return 'a look at GitHub starts only on a repository of this project: use the repository of this project';
      if ((await this.deps.leadMode(lead, spec).catch(() => 'unknown' as const)) !== 'free')
        return "the owner's setting for reading GitHub does not allow a look now: ask the owner to switch it on";
    }
    return undefined;
  }

  /**
   * An older watch that is still waiting for a yes is NOT started in silence: its command was stored when a yes was asked for, and no runtime asked for it at
   * this moment. Its ferret is told ONCE to start it again if it still needs it (the start then goes through its own runtime, as for any command), and the old row
   * is stopped. Only a watch its lead started and nothing refused: a yes that was taken back, or a question a person answered No or Not now, bars it for good and is
   * left alone. The Owner items call this before they raise a question, and the question closes in the pass that follows. `true`: the row was retired by this call.
   */
  async startAlone(task: string): Promise<boolean> {
    const row = await this.deps.store.get(task);
    // `approvedBy` is empty only for a watch nobody has turned away: a yes that was taken back, or a stop or a refused question by a person, bars it for good.
    if (
      row === undefined ||
      row.state !== 'active' ||
      row.approvedDigest !== null ||
      row.approvedBy !== null ||
      row.creator !== row.lead
    )
      return false;
    // A runtime with walls keeps its question until the check runs inside them: it is not retired.
    if (((await this.deps.walled?.(row.lead as FerretId).catch(() => 'unknown' as const)) ?? 'open') !== 'open')
      return false;
    const now = this.deps.clock.now();
    if ((await this.deps.store.finish(task, row, 'stopped', stopWatch(row.stats, now))) !== 'done') return false;
    this.deps.abort(task);
    // Told once, after the row is gone: a send that fails leaves nothing waiting, and the same request id would never be sent twice.
    await this.deps
      .tell?.(row.lead as FerretId, `watch-retired:${task}:${String(row.generation)}`, retiredWords(task, row.spec))
      .catch(() => false);
    this.deps.changed?.(task);
    return true;
  }

  /** A person turned the question of this waiting watch away: a start without a yes is closed to it until a person says yes. */
  async turnedAway(task: string): Promise<void> {
    const row = await this.deps.store.get(task);
    if (row?.state === 'active' && row.approvedDigest === null && row.approvedBy === null)
      await this.deps.store.bar(task, row.generation);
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
      const facts = endFacts(row.spec, now, stopped, row.approvedBy === 'self');
      const end = facts === undefined ? undefined : { facts, lead: row.lead, notify: who !== row.lead, at: now };
      // A PERSON's stop is the last word: the ferret's next start of this task asks once (a stop by the ferret itself marks nothing). The mark is written in the same
      // write as the stop, so no start slips in between.
      const done = await this.deps.store.finish(task, row, 'stopped', stopped, end, caller.kind === 'owner');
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
      alone: row.approvedBy === 'self',
      generation: row.generation,
      command: row.spec.probe.target,
      github: row.spec.probe.kind === 'github',
      everySec: row.spec.everySec,
      until: row.spec.window === 'forever' ? undefined : row.spec.window.until,
    };
  }

  /** Every ACTIVE watch whose lead started it for itself and that stands approved now: the quiet line is raised for each. */
  async startedAlone() {
    return (await this.deps.store.active(RECENT_WATCHES))
      .map(row => this.factsOf(row))
      .filter(facts => facts.alone && facts.approval === 'approved');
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
      window: ((report: ReturnType<typeof windowState>) => ({
        ...report,
        canProve: report.canProve && row.approvedBy !== 'self',
      }))(windowState(row.spec, this.deps.clock.now(), row.stats)),
      ...(row.approvedBy === 'self' ? { startedAlone: true } : {}),
      ...(row.state === 'active' && row.approvedDigest === null && namesGh(row.spec) ? { note: GH_HINT } : {}),
      messagesToday: (await this.deps.store.messages(task, this.deps.clock.nowMs() - DAY_MS)).told,
      recent: [...(await this.deps.store.recent(task, RECENT))],
    };
  }
}
