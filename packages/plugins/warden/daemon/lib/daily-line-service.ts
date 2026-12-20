import type { Outage } from '../../contract/outages.ts';
import { dailyLine, dailyLineRef, previousDay } from './daily-line.ts';
import type { MachineKeyedPort } from './machine-notices.ts';
import type { WardenAction } from './protocol.ts';

export interface DailyLinePorts {
  nowMs(): number;
  actions(): Promise<readonly WardenAction[]>;
  outages(): Promise<readonly Outage[]>;
  notices: MachineKeyedPort;
  /** Whether the feature is still armed: asked right before the one write, so nothing new is written once disarming starts. */
  armed(): boolean;
}

/**
 * Says yesterday's line, once. The raise is keyed by the Pacific day and kept for life (`raiseOnce`), so neither a second
 * look nor a restart says it twice, and no marker of ours is kept. A day that was never said (the daemon was off through it)
 * is not said late. A read that fails says nothing and is tried again at the next look. The date is read again right before
 * the raise: a look that began just before midnight says nothing and the next look says the day that has just ended.
 */
export class DailyLineService {
  constructor(private readonly ports: DailyLinePorts) {}

  async say(): Promise<'said' | 'nothing'> {
    const now = this.ports.nowMs();
    const day = previousDay(now);
    const line = dailyLine({
      ...day,
      actions: await this.ports.actions(),
      outages: await this.ports.outages(),
      nowMs: now,
    });
    if (line === undefined || previousDay(this.ports.nowMs()).day !== day.day || !this.ports.armed()) return 'nothing';
    await this.ports.notices.raiseOnce(dailyLineRef(day.day), line);
    return 'said';
  }
}
