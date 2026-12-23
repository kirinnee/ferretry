import type { StatePort } from '@ferretry/kernel/contract';
import { REMINDER_ZONE_STATE } from '../../../contract/index.ts';

/** What the file said when it was first read: a zone, nothing (no file), or damage. */
type Found = { readonly zone: string | undefined; readonly damaged: boolean };

/**
 * The zone of the owner device last in use, kept in Usage's state folder (never in `config/usage.yaml`). Read once, then
 * held in memory; a report that changes nothing writes nothing.
 *
 * A DAMAGED file fails closed: `current()` answers `undefined` ("no zone", so the evening job stays quiet) until a device
 * reports in this run, because falling back to the host's zone would ask at the wrong local hour. The kernel refuses to
 * write over the damaged file, so that report lasts until restart. A fresh install (no file, nothing reported) is not
 * damage: it answers the host's zone, as it always did.
 */
export class StateReminderZone {
  private loaded: Promise<Found> | undefined;
  /** The reported zone as far as it is known, for a sentence built without waiting. */
  private zone: string | undefined;

  constructor(
    private readonly state: StatePort,
    private readonly host: () => string,
  ) {}

  async current(): Promise<string | undefined> {
    const found = await this.known();
    return found.zone ?? (found.damaged ? undefined : this.host());
  }

  /**
   * The zone a device REPORTED, and only that: unlike `current()` it never falls back to the host's zone, because a sentence
   * that names an end in the host's zone (UTC on a server) would be worse than naming it in the budget's own. `undefined`:
   * nothing reported yet, or the file is damaged.
   */
  async reported(): Promise<string | undefined> {
    return (await this.known()).zone;
  }

  /** {@link reported} as far as it is known right now: `undefined` until the file has been read once. Reads nothing itself. */
  reportedNow(): string | undefined {
    return this.zone;
  }

  async report(timeZone: string): Promise<void> {
    if ((await this.known()).zone === timeZone) return;
    this.zone = timeZone;
    this.loaded = Promise.resolve({ zone: timeZone, damaged: false });
    await this.state.write(REMINDER_ZONE_STATE, { timeZone }).catch(error => {
      if (!(error instanceof Error && error.name === 'StoreDamagedError')) throw error;
    });
  }

  private known(): Promise<Found> {
    this.loaded ??= this.read().then(found => {
      this.zone ??= found.zone;
      return found;
    });
    return this.loaded;
  }

  private async read(): Promise<Found> {
    const read = await this.state.read(REMINDER_ZONE_STATE).catch(() => undefined);
    if (read?.ok !== true) return { zone: undefined, damaged: true };
    if (read.value !== undefined) return { zone: read.value.timeZone, damaged: false };
    // A narrower file that is damaged reads as `ok` with no value, exactly like a missing one: only a file that exists yet
    // yields nothing is damage (and a look that fails is treated as one: fail closed).
    const there = await this.state.version(REMINDER_ZONE_STATE).catch(() => ({}));
    return { zone: undefined, damaged: there !== undefined };
  }
}
