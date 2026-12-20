import type { Outage } from '../../contract/outages.ts';
import { dailyLine, dailyLineRef, previousDay } from './daily-line.ts';
import type { ListedNoticesStore, MachineAgendaPort } from './machine-notices.ts';
import type { WardenAction } from './protocol.ts';

export interface DailyLinePorts {
  nowMs(): number;
  actions(): Promise<readonly WardenAction[]>;
  outages(): Promise<readonly Outage[]>;
  listed: ListedNoticesStore;
  notices: MachineAgendaPort;
}

/**
 * Says yesterday's line, once. The day's own key is the memory (said and kept), so neither a second look nor a restart says it
 * twice. A day that was never said (the daemon was off through it) is not said late. A read that fails says nothing and is
 * tried again at the next look.
 */
export class DailyLineService {
  constructor(private readonly ports: DailyLinePorts) {}

  async say(): Promise<'said' | 'nothing' | 'already'> {
    const now = this.ports.nowMs();
    const day = previousDay(now);
    const ref = dailyLineRef(day.day);
    if ((await this.ports.listed.read(ref)).size > 0) return 'already';
    const line = dailyLine({
      ...day,
      actions: await this.ports.actions(),
      outages: await this.ports.outages(),
      nowMs: now,
    });
    if (line === undefined) return 'nothing';
    await this.ports.notices.raiseOrUpdate(ref, line, [day.day]);
    // The day before yesterday's key has done its work: the ledger keeps two days, never a year of them.
    await this.ports.listed.forget(dailyLineRef(previousDay(day.start).day));
    return 'said';
  }
}
