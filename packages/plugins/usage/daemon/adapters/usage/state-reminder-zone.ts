import type { StatePort } from '@ferretry/kernel/contract';
import { REMINDER_ZONE_STATE } from '../../../contract/index.ts';

/**
 * The zone of the owner device last in use, kept in Usage's state folder (never in `config/usage.yaml`). Read once, then
 * held in memory; a report that changes nothing writes nothing. A damaged file reads as "nothing reported" and the kernel
 * refuses to write over it, so a report made meanwhile lasts until restart (a reminder clock is not worth a failure).
 */
export class StateReminderZone {
  private loaded: Promise<string | undefined> | undefined;

  constructor(
    private readonly state: StatePort,
    private readonly host: () => string,
  ) {}

  async current(): Promise<string> {
    return (await this.known()) ?? this.host();
  }

  async report(timeZone: string): Promise<void> {
    if ((await this.known()) === timeZone) return;
    this.loaded = Promise.resolve(timeZone);
    await this.state.write(REMINDER_ZONE_STATE, { timeZone }).catch(error => {
      if (!(error instanceof Error && error.name === 'StoreDamagedError')) throw error;
    });
  }

  private known(): Promise<string | undefined> {
    this.loaded ??= this.read();
    return this.loaded;
  }

  private async read(): Promise<string | undefined> {
    const read = await this.state.read(REMINDER_ZONE_STATE).catch(() => undefined);
    return read?.ok === true ? read.value?.timeZone : undefined;
  }
}
