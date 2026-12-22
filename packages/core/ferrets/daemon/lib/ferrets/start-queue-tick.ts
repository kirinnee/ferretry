import type { Log, MachineHold } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId, StartFailure } from '../../../contract/index.ts';
import type { LeftLine, StartLine } from './start-line.ts';

/** What a release answers the tick: who left the line, and how its start went. */
export interface Released {
  readonly left: LeftLine;
  readonly result: Result<FerretId, StartFailure>;
}

/** The job that looks at the line: the first look rebuilds it after a restart, every look after that may start one. */
export const START_QUEUE_JOB = 'ferrets.start-queue';

/** What the tick stands on, each through its one owner. */
export interface StartQueueTickPorts {
  readonly line: StartLine;
  /** The ferrets that may be waiting after a restart (recorded `starting`, no pane); a queue file decides which are. */
  readonly candidates: () => readonly FerretId[];
  /** The machine's own opinion (the load guard), read each look; `undefined`: no opinion, nothing is released. */
  readonly hold: () => MachineHold | undefined;
  /** Whether the ferret still exists and is not stopped (a lead that is not alive left its helpers nobody to report to). */
  readonly alive: (ferret: FerretId) => boolean;
  readonly release: (ferret: FerretId) => Promise<Released | undefined>;
  readonly stop: (ferret: FerretId, reason: string) => Promise<void>;
  /** One message to the asker (never throws: a refusal is a message not delivered, and the start stands). */
  readonly tell: (lead: FerretId, ferret: FerretId, text: string) => Promise<void>;
  readonly nameOf: (ferret: string) => string | undefined;
  readonly nowMs: () => number;
  readonly log: Pick<Log, 'warn'>;
}

/** `nova started after waiting 6 min for memory.` Pure. */
export function startedNotice(name: string, left: LeftLine, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(left.since)) / 60_000));
  const what = waitingForWords(left.waitingFor);
  return `${name} started after waiting ${minutes < 1 ? 'under a minute' : `${String(minutes)} min`} for ${what}.`;
}

const waitingForWords = (waitingFor: LeftLine['waitingFor']): string =>
  waitingFor === 'disk'
    ? 'disk space'
    : waitingFor === 'load'
      ? 'the machine to be less busy'
      : waitingFor === 'daemon'
        ? 'Ferretry to free its memory'
        : waitingFor === 'delay'
          ? 'the machine to catch up'
          : 'memory';

/**
 * One look at the line. It never measures: it reads the machine's own hold, and
 * - the FIRST look rebuilds the line from the queue files and releases NOTHING that look (a restart must not start a burst);
 * - a ferret whose lead is gone is stopped, never started (that is a cancel, so it does not need the machine's room);
 * - when the machine holds starts, or gives no reading, nothing is released;
 * - otherwise the OLDEST ferret starts, one per look, so the load guard has re-sampled before the next one.
 * A look that is still running when the next fires is the kernel's to coalesce (one job, never two copies).
 */
export class StartQueueTick {
  private rebuilt = false;

  constructor(private readonly ports: StartQueueTickPorts) {}

  async run(signal: AbortSignal): Promise<void> {
    if (!this.rebuilt) {
      await this.ports.line.rebuild(this.ports.candidates());
      this.rebuilt = true;
      return;
    }
    await this.stopOrphans(signal);
    if (signal.aborted) return;
    const hold = this.ports.hold();
    if (hold === undefined || hold.holdStarts) return;
    const next = this.ports.line.next();
    if (next === undefined) return;
    const done = await this.ports.release(next).catch((): undefined => {
      this.ports.log.warn('a waiting start could not be released', { ferret: next });
      return undefined;
    });
    if (done === undefined || !done.result.ok) return;
    const lead = done.left.parent;
    if (lead === undefined || !this.ports.alive(lead)) return;
    const name = this.ports.nameOf(next) ?? next;
    await this.ports.tell(lead, next, startedNotice(name, done.left, this.ports.nowMs())).catch(() => undefined);
  }

  /** A waiting ferret whose lead has ended is stopped ("lead is gone"): its result would report to nobody. */
  private async stopOrphans(signal: AbortSignal): Promise<void> {
    for (const { id, parent } of this.ports.line.led()) {
      if (signal.aborted) return;
      if (this.ports.alive(parent)) continue;
      await this.ports.stop(id, 'its lead is gone').catch(() => undefined);
    }
  }
}
