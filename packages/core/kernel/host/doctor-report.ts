import type { Cancel, StoreHealth, WorkersPort } from '../contract/index.ts';
import { type DoctorReport, DoctorReportSchema } from '../contract/doctor.ts';
import { DB_LIMITS } from '../worker-db/index.ts';
import type { DoctorLine } from './host.ts';

/** Today's sentence (`daemon/src/lib/core/doctor.ts`): what a presence report does and does not prove. */
const LIMITATION =
  "Resolving a program and stating that this host could run it is all this report proves — nothing here was launched but `tmux -V` and one version question to this daemon's own tmux server. It does not prove a harness is signed in, has credit, or can reach its provider.";

const impactOf = (line: DoctorLine): string =>
  line.fix ??
  (line.state === 'ok'
    ? 'Nothing is affected.'
    : line.state === 'warn'
      ? 'Ferretry keeps working, with less than it could do.'
      : 'Ferretry cannot rely on this until it is resolved.');

/**
 * `GET /v1/doctor`'s body (today's {@link DoctorReport}) from the checks every plugin ran: a failing check is a
 * `required` thing that is `missing`, a warning an `optional` one, a passing one `present`. `ready` is "nothing
 * failed". The harness lists are Runtimes' to give; the kernel names none. Details are the checks' own sentences,
 * which never carry a secret (the doctor contract).
 */
export function doctorReport(lines: readonly DoctorLine[]): DoctorReport {
  return DoctorReportSchema.parse({
    checks: lines.map(line => ({
      name: line.name ?? (line.check === undefined ? line.plugin : `${line.plugin}: ${line.check}`),
      requirement: line.requirement ?? (line.state === 'fail' ? 'required' : 'optional'),
      status: line.notApplicable === true ? 'not_applicable' : line.state === 'ok' ? 'present' : 'missing',
      summary: line.detail === '' ? 'No detail.' : line.detail,
      impact: impactOf(line),
    })),
    harnesses: [],
    ready: lines.every(line => line.state !== 'fail'),
    limitation: LIMITATION,
  });
}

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
            fix: `It retries by itself every ${DB_LIMITS.downRetryMs / 60_000} minutes; read the daemon log for why the worker ends. Restarting the daemon only tries now.`,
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
