import type { Outage } from '../../contract/outages.ts';
import { dailyLine, dailyLineRef, previousDay, type WeeklyReading } from './daily-line.ts';
import type { MachineKeyedPort } from './machine-notices.ts';
import type { WardenAction } from './protocol.ts';

export interface DailyLinePorts {
  nowMs(): number;
  actions(): Promise<readonly WardenAction[]>;
  outages(): Promise<readonly Outage[]>;
  /** Every login's weekly reading now (an unreadable Logins is `[]`: nothing is named, and the line is still said). */
  weekly(): Promise<readonly WeeklyReading[]>;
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
    // The day is fixed BEFORE the reads, and checked again after them: a look that spans midnight read the actions of a day
    // that had not ended and says nothing (the next look says it), because the day's key is kept for life.
    const day = previousDay(this.ports.nowMs());
    const actions = await this.ports.actions();
    const outages = await this.ports.outages();
    const weekly = await this.ports.weekly().catch(() => []);
    // The clock for the readings is read AFTER the reads: a reading is as old as it is when it is said, not when the look began.
    const now = this.ports.nowMs();
    if (previousDay(now).day !== day.day) return 'nothing';
    const line = dailyLine({ ...day, actions, outages, weekly, nowMs: now });
    if (line === undefined || !this.ports.armed()) return 'nothing';
    await this.ports.notices.raiseOnce(dailyLineRef(day.day), line);
    return 'said';
  }
}
