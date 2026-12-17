import type { Cancel, StoreHealth, WorkersPort } from '../contract/index.ts';
import type { DoctorLine } from './host.ts';

/**
 * THE HOST'S VIEW OF THE DATABASE WORKERS: every worker-db store that opens through a port this hands out is listed here
 * while it is open, so the doctor can name one whose worker keeps dying (`down`) or is being reopened (`restarting`),
 * and its restart and stop sentences reach the log. A store on a port that was not handed out here (a test's) is simply
 * not listed.
 */
export class StoreWatch {
  readonly #open = new Set<{ readonly plugin: string; readonly store: string; readonly health: () => StoreHealth }>();

  /** @param warn Where a store's sentence goes: the kernel's log, naming the plugin and the store. */
  constructor(private readonly warn: (sentence: string, fields: { plugin: string; store: string }) => void) {}

  /** `base` with this plugin's stores listed and logged. */
  portFor(plugin: string, base: WorkersPort): WorkersPort {
    return {
      start: (url, options) => base.start(url, options),
      track: (store, health): Cancel => {
        const entry = { plugin, store, health };
        this.#open.add(entry);
        return () => void this.#open.delete(entry);
      },
      warn: (store, sentence) => this.warn(sentence, { plugin, store }),
    };
  }

  /** One failing row per store that gave up, one warning per store that is being reopened; a healthy store has none. */
  lines(): readonly DoctorLine[] {
    return [...this.#open].flatMap((entry): DoctorLine[] => {
      const health = entry.health();
      const name = `${entry.plugin}: ${entry.store} store`;
      if (health.state === 'down')
        return [
          {
            plugin: entry.plugin,
            state: 'fail',
            name,
            detail: `${entry.store}: ${health.lastError ?? 'the database worker is down'}`,
            fix: 'Read the daemon log for why the worker ends, then restart the daemon to try again.',
          },
        ];
      if (health.state === 'restarting')
        return [
          {
            plugin: entry.plugin,
            state: 'warn',
            name,
            detail: `${entry.store}: the database worker is being opened again after it ended${health.lastError === undefined ? '' : ` (${health.lastError})`}.`,
            fix: 'It is waiting before the next try; if this stays, read the daemon log.',
          },
        ];
      return [];
    });
  }
}
