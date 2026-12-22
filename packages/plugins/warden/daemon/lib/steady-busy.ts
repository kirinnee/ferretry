/**
 * THE BUSY SET (design piece 13, Steady reads): Warden tells Usage's shared steady-read job which logins are busy, and
 * nothing else. A login is busy while a ferret works on a runtime that signs in with it; Usage reads a busy login every
 * 15 s and an idle one hourly, so the busy set must reach Usage on its own steady tick, not only when a move happens to
 * read the fleet's facts (a working login would otherwise stay on the hourly cadence).
 *
 * WHAT IT NEVER DOES, each a refusal with its own test:
 *
 * - send a busy set it could not read (Runtimes, Logins or Ferrets failing, or not there): nothing is sent, so Usage
 *   keeps the set it last had and an unknown is never read as "nobody is busy";
 * - run two ticks at once (a slow Usage read is one tick, the next is skipped) or run once it was told to stop;
 * - throw into its caller: a failure is journalled once per run of failures and the next tick tries again.
 */

/** The runtimes' rows as far as the busy set reads them. */
export interface BusyRuntimeRow {
  readonly name: string;
  readonly credential: { readonly id: string };
}

/** What one tick sends Usage: every login, and the ones working ferrets sign in with. */
export interface BusyRequest {
  readonly logins: readonly string[];
  readonly busy: readonly string[];
}

export interface SteadyBusyPorts {
  /** The runtimes catalog, or `undefined` while Runtimes is not there. Rejects when it cannot be read. */
  catalog(): Promise<readonly BusyRuntimeRow[] | undefined>;
  /** The ids of every login Logins lists, or `undefined` while Logins is not there. Rejects when it cannot be read. */
  logins(): Promise<readonly string[] | undefined>;
  /** The runtime names of the ferrets working now. Rejects when Ferrets cannot say. */
  working(): Promise<readonly string[]>;
  /** Tell Usage's steady-read job; `false` when Usage has no steady reads (nothing was told). */
  send(request: BusyRequest): Promise<boolean>;
  /** Whether the Warden was told to stop. */
  stopped(): boolean;
  journal(type: string, data: Readonly<Record<string, unknown>>): void;
}

/** What one tick came to. */
export type SteadyBusyTick = 'sent' | 'skipped' | 'failed';

/** The credential ids of the runtimes whose name is in `names`, each once, in catalog order. */
export function busyLogins(catalog: readonly BusyRuntimeRow[], names: ReadonlySet<string>): readonly string[] {
  return [...new Set(catalog.filter(runtime => names.has(runtime.name)).map(runtime => runtime.credential.id))];
}

export class WardenSteadyBusy {
  private reading = false;
  private failing = false;

  constructor(private readonly ports: SteadyBusyPorts) {}

  /** One tick: read who is working, tell Usage. Total: it never throws, and a tick that overlaps another does nothing. */
  async tick(): Promise<SteadyBusyTick> {
    if (this.reading || this.ports.stopped()) return 'skipped';
    this.reading = true;
    try {
      const [catalog, logins, working] = await Promise.all([
        this.ports.catalog(),
        this.ports.logins(),
        this.ports.working(),
      ]);
      // Without Runtimes or Logins nothing is known of a login, so nothing is said; a stop that came while reading wins.
      if (catalog === undefined || logins === undefined || this.ports.stopped()) return 'skipped';
      const told = await this.ports.send({ logins, busy: busyLogins(catalog, new Set(working)) });
      this.failing = false;
      return told ? 'sent' : 'skipped';
    } catch (error) {
      if (!this.failing) this.ports.journal('warden.steady_busy_failed', { error: String(error) });
      this.failing = true;
      return 'failed';
    } finally {
      this.reading = false;
    }
  }
}
