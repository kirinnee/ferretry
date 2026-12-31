import type { Log, MachineHold } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId, StartFailure } from '../../../contract/index.ts';
import { type LeftLine, type StartLine, waitingForWords } from './start-line.ts';

/** What a release answers the tick: who left the line, and how its start went. */
interface Released {
  readonly left: LeftLine;
  readonly result: Result<FerretId, StartFailure>;
}

/** The job that looks at the line: the first look rebuilds it after a restart, every look after that may start one. */
export const START_QUEUE_JOB = 'ferrets.start-queue';

/**
 * Where a waiting ferret's lead stands, from the ferret list:
 * - `alive`: running, or on its way up (a start, a resume, a revive writes `starting`);
 * - `ended`: ended on somebody's decision (a stop, a `signal done`, a clean exit) or no longer known at all;
 * - `down`: ended the way a crash ends (its terminal vanished, a signal, a failed start): a restart or a revive may bring it back.
 */
export type LeadState = 'alive' | 'ended' | 'down';

/** How long a lead must stay ended before its waiting helpers go to the next one above it, or are cancelled when there is none (a restart's stop-then-start takes a few looks). */
export const LEAD_ENDED_GRACE_MS = 15_000;
/** How long a lead that went down may be gone before the same happens (a reboot's auto-resume is minutes). */
export const LEAD_DOWN_GRACE_MS = 10 * 60_000;

/**
 * When ONLY the machine's CPU holds starts (`MachineHold.cpuOnly`: load average or CPU stall, with memory, disk, the daemon's own
 * memory and loop, the memory stall and the IO stall all open), a start that has waited this long goes anyway: the other
 * projects on the machine may keep it busy for hours, and a helper that never starts is worse than one that starts late.
 * Counted from the queue file's wall-clock `since`, so a restart does not reset the waiting age (clock steps still affect it).
 */
export const CPU_ONLY_AFTER_MS = 5 * 60_000;
/** After such a start the next one waits this long, so a busy machine gets one helper at a time (and a restart is no burst). */
export const CPU_ONLY_EVERY_MS = 2 * 60_000;

/** Why a waiting start is stopped that nothing can start any more. */
const UNREADABLE = 'its waiting request could not be read';

/** What the tick stands on, each through its one owner. */
export interface StartQueueTickPorts {
  readonly line: StartLine;
  /** The ferrets that may be waiting after a restart (recorded `starting`); a queue file decides which are. */
  readonly candidates: () => readonly FerretId[];
  /** The machine's own opinion (the load guard), read each look; `undefined`: no opinion, nothing is released. */
  readonly hold: () => MachineHold | undefined;
  readonly leadState: (lead: FerretId) => LeadState;
  /** The nearest ferret above an ended lead that is up; `undefined` when none is. */
  readonly leadAbove: (lead: FerretId) => FerretId | undefined;
  /** Gives a waiting start another lead, in its place in the line; `false` when it could not be done. */
  readonly leadBy: (ferret: FerretId, lead: FerretId) => Promise<boolean>;
  readonly release: (ferret: FerretId) => Promise<Released | undefined>;
  readonly stop: (ferret: FerretId, reason: string) => Promise<void>;
  /** One message to the asker (never throws: a refusal is a message not delivered, and the start stands). */
  readonly tell: (lead: FerretId, ferret: FerretId, text: string) => Promise<void>;
  readonly nameOf: (ferret: string) => string | undefined;
  readonly nowMs: () => number;
  readonly log: Pick<Log, 'warn'>;
}

/** `6 min`, or `under a minute`. Pure. */
function waitedWords(left: LeftLine, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(left.since)) / 60_000));
  return minutes < 1 ? 'under a minute' : `${String(minutes)} min`;
}

/** `nova started after waiting 6 min for memory.` Pure. */
export function startedNotice(name: string, left: LeftLine, nowMs: number): string {
  return `${name} started after waiting ${waitedWords(left, nowMs)} for ${waitingForWords(left.waitingFor)}.`;
}

/** `nova could not start after waiting 6 min for memory: <why>. Do it yourself, or ask again.` Pure. */
export function failedNotice(name: string, left: LeftLine, nowMs: number, reason: string): string {
  return `${name} could not start after waiting ${waitedWords(left, nowMs)} for ${waitingForWords(left.waitingFor)}: ${reason}. Do it yourself, or ask again.`;
}

/** `nova never started: it was cancelled after waiting 6 min for memory.` Pure. */
export function cancelledNotice(name: string, left: LeftLine, nowMs: number): string {
  return `${name} never started: it was cancelled after waiting ${waitedWords(left, nowMs)} for ${waitingForWords(left.waitingFor)}. Do it yourself, or ask again.`;
}

/**
 * One look at the line. It never measures: it reads the machine's own hold, and
 * - the FIRST look rebuilds the line from the queue files and releases NOTHING that look (a restart must not start a burst);
 * - helpers whose lead ended on somebody's decision (and stayed ended for a short grace) keep their place and go to the next one
 *   above it that is up; with none above they are cancelled. A lead that went down like a crash is waited for (minutes) first,
 *   because a reboot's auto-resume or a revive brings it back; never started meanwhile;
 * - when the machine holds starts, or gives no reading, nothing is released;
 * - otherwise the OLDEST helper whose lead is up starts, one per look, so the load guard has re-sampled before the next one.
 * A look that is still running when the next fires is the kernel's to coalesce (one job, never two copies).
 */
export class StartQueueTick {
  private rebuilt = false;
  /** Spacing starts at rebuild and again at dispatch AND completion, including failures; a restart waits the full interval. */
  private lastCpuOnlyAt: number | undefined;
  /** Latest wall sample, including completion, so a rollback above the spacing anchor is still seen. */
  private lastObservedAt: number | undefined;
  /** The clock port is wall time: require twelve five-second looks too, so a forward step cannot release on the next look. */
  private cpuOnlyLooks = 0;
  /** When each lead was first seen not up (a lead that is up again is forgotten). */
  private readonly notUpSince = new Map<FerretId, number>();

  constructor(private readonly ports: StartQueueTickPorts) {}

  async run(signal: AbortSignal): Promise<void> {
    if (!this.rebuilt) {
      const { unreadable } = await this.ports.line.rebuild(this.ports.candidates());
      this.rebuilt = true;
      for (const id of unreadable)
        await this.ports.stop(id, UNREADABLE).catch(() => undefined);
      this.spaceCpuOnly();
      return;
    }
    await this.passOn(signal);
    if (signal.aborted) return;
    // A backward wall-clock step starts a fresh spacing window, rather than waiting for the old clock to catch up.
    const now = this.ports.nowMs();
    if (this.lastObservedAt !== undefined && now < this.lastObservedAt) this.spaceCpuOnly();
    this.lastObservedAt = now;
    this.cpuOnlyLooks = Math.min(12, this.cpuOnlyLooks + 1);
    const hold = this.ports.hold();
    if (hold === undefined) return;
    const next = this.ports.line
      .entries()
      .find(each => each.parent === undefined || this.ports.leadState(each.parent) === 'alive');
    if (next === undefined) return;
    if (hold.holdStarts) {
      if (!this.cpuOnlyMayStart(hold, next.since)) return;
      this.spaceCpuOnly();
    }
    const done = await this.ports.release(next.id).catch((): undefined => {
      this.ports.log.warn('a waiting start could not be released', { ferret: next.id });
      return undefined;
    });
    if (hold.holdStarts) this.spaceCpuOnly();
    const lead = done?.left.parent;
    if (done === undefined || lead === undefined || this.ports.leadState(lead) !== 'alive') return;
    const name = this.ports.nameOf(next.id) ?? next.id;
    const text = done.result.ok
      ? startedNotice(name, done.left, this.ports.nowMs())
      : failedNotice(name, done.left, this.ports.nowMs(), done.result.error.reason);
    await this.ports.tell(lead, next.id, text).catch(() => undefined);
  }

  private spaceCpuOnly(): void {
    this.lastCpuOnlyAt = this.ports.nowMs();
    this.lastObservedAt = this.lastCpuOnlyAt;
    this.cpuOnlyLooks = 0;
  }

  /** Whether a start held ONLY by the CPU has waited long enough, and the last one through that hold went long enough ago. */
  private cpuOnlyMayStart(hold: MachineHold, since: string): boolean {
    if (hold.cpuOnly !== true) return false;
    const now = this.ports.nowMs();
    const waitedSince = Date.parse(since);
    if (!Number.isFinite(waitedSince) || now - waitedSince < CPU_ONLY_AFTER_MS) return false;
    return this.cpuOnlyLooks >= 12 && this.lastCpuOnlyAt !== undefined && now - this.lastCpuOnlyAt >= CPU_ONLY_EVERY_MS;
  }

  /**
   * One waiting start goes to the next lead above. When that could not be written now it is tried again at the next look: nothing is lost,
   * it waits. One that still stands in the line with its old lead, though nothing failed, has a request that cannot be read: nothing can
   * ever start it, so it is stopped.
   */
  private async giveTo(id: FerretId, from: FerretId, above: FerretId): Promise<void> {
    const given = await this.ports.leadBy(id, above).catch((): undefined => {
      this.ports.log.warn('a waiting start could not be given to the next lead', { ferret: id });
      return undefined;
    });
    if (given === false && this.ports.line.ofLead(from).includes(id))
      await this.ports.stop(id, UNREADABLE).catch(() => undefined);
  }

  /** The waiting helpers of a lead that is not up go to the next one above, or are cancelled, once its end has stood long enough for what it was. */
  private async passOn(signal: AbortSignal): Promise<void> {
    const now = this.ports.nowMs();
    const leads = new Set(this.ports.line.led().map(each => each.parent));
    for (const lead of this.notUpSince.keys()) if (!leads.has(lead)) this.notUpSince.delete(lead);
    for (const lead of leads) {
      if (signal.aborted) return;
      const state = this.ports.leadState(lead);
      if (state === 'alive') {
        this.notUpSince.delete(lead);
        continue;
      }
      const since = this.notUpSince.get(lead) ?? now;
      this.notUpSince.set(lead, since);
      if (now - since < (state === 'ended' ? LEAD_ENDED_GRACE_MS : LEAD_DOWN_GRACE_MS)) continue;
      const above = this.ports.leadAbove(lead);
      for (const id of this.ports.line.ofLead(lead))
        if (above === undefined) await this.ports.stop(id, 'its lead is gone').catch(() => undefined);
        else await this.giveTo(id, lead, above);
    }
  }
}
