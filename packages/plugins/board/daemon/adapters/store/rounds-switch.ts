import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { RoundsSwitchFile } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';

/**
 * Since when the board starts rounds by itself (`state/board/rounds-switch.json`). A yes given before it starts nothing, so a file that is
 * damaged or gone reads as "not yet": the time is taken anew, and what was approved before is started by hand.
 */
export class RoundsSwitch {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, RoundsSwitchFile>,
    private readonly diagnostics: BoardDiagnostics,
  ) {}

  async since(): Promise<Instant | undefined> {
    const read = await this.state.read(this.file);
    if (!read.ok) this.diagnostics.warn('since when rounds start by themselves is damaged; it is taken anew');
    return (read.ok ? read.value?.since : undefined) ?? undefined;
  }

  /** Keeps the time the switch went on, and forgets it when it goes off. */
  async follow(on: boolean, now: Instant): Promise<void> {
    if (on === ((await this.since()) !== undefined)) return;
    await this.state.write(this.file, { format: 1, since: on ? now : null });
  }

  /** Since when something the board must read before a start cannot be read, and whether the owner was told. */
  async unread(): Promise<RoundsSwitchFile['unread']> {
    const read = await this.state.read(this.file);
    return read.ok ? read.value?.unread : undefined;
  }

  async keepUnread(unread: RoundsSwitchFile['unread']): Promise<void> {
    const since = (await this.since()) ?? null;
    await this.state.write(this.file, { format: 1, since, ...(unread === undefined ? {} : { unread }) });
  }
}
