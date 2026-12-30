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
import { instantFromEpochMs } from '@ferretry/std';
import {
  emptyStats,
  MAX_WATCHES,
  SELF_START_DAYS,
  SELF_START_LIMIT,
  stopWatch,
  type WatchApproveRequest,
  type WatchRow,
  type WatchStartRequest,
  windowState,
} from '../../../contract/index.ts';
import { callerKey, type LoopCaller } from '../caller.ts';
import { BARRED } from '../../../contract/watch-wire.ts';
import {
  type Asker,
  approvalHolds,
  bindingDigest,
  endsWithin,
  GH_HINT,
  mayApprove,
  mayStartAlone,
  namesGh,
} from './approval.ts';
import type { WatchSpec } from '../../../contract/index.ts';
import { type LeadMode, NewPages, RESTART_HINT, standsAlone } from './look.ts';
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
  /**
   * Whether this ferret's own mode runs any command unasked, read NOW: `free` only when its runtime's agent permissions are `skip` (no
   * question, no sandbox). Auto, every other mode and a mode that cannot be read are `ask`: the watch then asks the owner once.
   */
  readonly leadMode: (lead: FerretId, spec: WatchSpec) => Promise<LeadMode>;
  /**
   * Whether this task is the ferret's own (the Board's rule for who may move it: the task's owner or its assignee). A ferret starts a watch alone only on
   * a task that is its own: another ferret's task, or the owner's, asks. A Board that cannot be read is no.
   */
  readonly taskIsOwnedBy: (task: string, ferret: FerretId) => Promise<boolean>;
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
  private readonly pages: NewPages;

  constructor(private readonly deps: WatchServiceDeps) {
    this.pages = new NewPages(() => deps.clock.nowMs());
  }

  async start(asker: Asker, requestId: string, task: string, request: WatchStartRequest): Promise<WatchRow> {
    const { caller } = asker;
    const spec = this.withEnd(caller, request.spec);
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
    const approving = folder !== undefined && mayApprove(asker, spec).allowed;
    // No person said yes, but the ferret may start this one for itself: ONLY under the rules of {@link alone}, and it is the same approval (the same
    // binding digest), so a spawn still goes through `approvedWatch` and nowhere else.
    const aloneAllowed =
      !approving &&
      earlier?.approvedBy !== BARRED &&
      folder !== undefined &&
      caller.kind === 'ferret' &&
      caller.ferret === lead.id &&
      (await this.alone(lead.id, task, spec, folder, 'new'));
    const approved = approving || aloneAllowed;
    const placed = await this.deps.store.start(callerKey(caller), requestId, {
      task,
      spec,
      stats: emptyStats(now),
      lead: lead.id,
      creator: callerKey(caller),
      approvedDigest: approved ? bindingDigest({ spec, lead: lead.id, folder, startedAt, generation }) : null,
      approvedBy: approving ? 'owner' : aloneAllowed ? 'self' : null,
      startedAt,
    });
    if (placed === 'exists') throw new ApiError(409, `${task} is already watched: stop that watch first`, 'exists');
    this.deps.started(task);
    this.deps.changed?.(task);
    return await this.read(task);
  }

  /**
   * A FERRET that names no end gets one, {@link SELF_START_DAYS} days from now: a watch with no end always asked the owner, and its ferret believed that
   * it watched. A person may still start one that runs until it is stopped.
   */
  private withEnd(caller: LoopCaller, spec: WatchSpec): WatchSpec {
    if (caller.kind !== 'ferret' || spec.window !== 'forever') return spec;
    return { ...spec, window: { until: instantFromEpochMs(this.deps.clock.nowMs() + SELF_START_DAYS * DAY_MS) } };
  }

  /**
   * THE RULES OF A START WITHOUT A YES (point 176), the part that does not depend on who asks: the lead's own mode runs any command unasked or the check is only a look (`look.ts`), the watch has an end within
   * {@link SELF_START_DAYS} days, and the lead holds fewer than {@link SELF_START_LIMIT} watches it started alone. The caller checks that the starter IS
   * the lead. A sixth watch, a longer end, a command in Auto or in a mode that cannot be read: the owner is asked once, as for any watch.
   */
  private async alone(
    lead: FerretId,
    task: string,
    spec: WatchSpec,
    folder: string,
    start: 'new' | 'waited',
  ): Promise<boolean> {
    if (!(await this.deps.taskIsOwnedBy(task, lead).catch(() => false))) return false;
    if (!mayStartAlone(spec)) return false;
    if (!endsWithin(spec, this.deps.clock.nowMs(), SELF_START_DAYS)) return false;
    if ((await this.deps.store.countSelf(lead)) >= SELF_START_LIMIT) return false;
    // A github probe is a read the PERSON's setting allows and that needs no sandbox: the lead's own mode is not the question there, but the repository must be the project's own.
    if (spec.probe.kind === 'github' && !(await this.deps.github?.own?.(spec.probe.target, lead).catch(() => false)))
      return false;
    const stands = standsAlone(await this.deps.leadMode(lead, spec).catch(() => 'unknown' as const), spec, folder);
    if (stands === 'free') return true;
    // One that waits already was asked about, and what is open with the owner is answered by the owner: only a new start is begun for being a look.
    if (start === 'waited') return false;
    // The last question, for it takes a place: a page the ferret may not open by a command of its own is counted by its address.
    return stands === 'look' && (spec.probe.kind !== 'http' || this.pages.take(lead, spec.probe.target));
  }

  /**
   * An older watch that is still waiting for a yes starts by itself when its ferret runs any command unasked, its starter was the lead and nothing was refused; one that is only a look waits on: the
   * Owner items call this before they raise a question, and an open question closes when the watch runs. `true`: it was approved by this call.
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
    const folder = this.deps.folderOf(row.lead as FerretId);
    if (folder === undefined) return false;
    if (!(await this.alone(row.lead as FerretId, task, row.spec, folder, 'waited'))) return false;
    const digest = bindingDigest({
      spec: row.spec,
      lead: row.lead,
      folder,
      startedAt: row.startedAt,
      generation: row.generation,
    });
    if (
      (await this.deps.store.approve(
        'self',
        `self:${task}:${String(row.generation)}`,
        task,
        digest,
        row.generation,
      )) === 'stale'
    )
      return false;
    // True only when the row, read again, STANDS approved by this call.
    const now = await this.deps.store.get(task);
    if (now?.approvedDigest !== digest || now.approvedBy !== 'self') return false;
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

  /** The way out of a wait, told to the ferret: a command that names `gh`, or one that waits only because the launch of its ferret is not known. */
  private async noteOf(row: WatchRecord): Promise<{ readonly note?: string }> {
    if (row.state !== 'active' || row.approvedDigest !== null) return {};
    if (namesGh(row.spec)) return { note: GH_HINT };
    if (row.spec.probe.kind !== 'command' || row.creator !== row.lead || row.approvedBy !== null) return {};
    const mode = await this.deps.leadMode(row.lead as FerretId, row.spec).catch(() => 'unknown' as const);
    return mode === 'restart' ? { note: RESTART_HINT } : {};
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
      ...(await this.noteOf(row)),
      messagesToday: (await this.deps.store.messages(task, this.deps.clock.nowMs() - DAY_MS)).told,
      recent: [...(await this.deps.store.recent(task, RECENT))],
    };
  }
}
