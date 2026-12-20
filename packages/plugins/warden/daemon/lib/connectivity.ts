/**
 * "Are we online?" — the one connectivity test Warden runs, and the ONE door every act asks (design: machine › Case 17).
 *
 * The answer comes from a test at most {@link TEST_FRESH_MS} old, else ONE test run for everyone who asks at once (a
 * shared promise, bounded by the probe's own timeout). A test that is unclear (no host known, a probe that threw, a mix
 * of answers and failures that proves nothing) is `unknown`, and an act then goes on as it did before this rule.
 * Offline means EVERY host asked failed at the connection; any HTTP answer at all is online.
 *
 * The outage is the span from the first failed test to the first good one. It is stored on each change, so a daemon
 * restart in the middle keeps it.
 */
import type { Outage } from '../../contract/outages.ts';
import { beginOutage, endOutage, openOutage, TEST_FRESH_MS } from './outage.ts';

export type Online = 'online' | 'offline' | 'unknown';

export interface OutageStore {
  read(): Promise<readonly Outage[]>;
  write(outages: readonly Outage[]): Promise<void>;
}

export interface ConnectivityPorts {
  /** `true`: the host answered anything. `false`: it failed at the connection (name, route, timeout). Throws: unclear. */
  probe(host: string): Promise<boolean>;
  nowMs(): number;
  store: OutageStore;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

export class Connectivity {
  private fresh: { readonly at: number; readonly state: 'online' | 'offline' } | undefined;
  private running: Promise<Online> | undefined;

  constructor(private readonly ports: ConnectivityPorts) {}

  /** Online, offline or unknown for a ferret that talks to `hosts`: from a test at most 30 s old, else one test. */
  async check(hosts: readonly string[]): Promise<Online> {
    const fresh = this.fresh;
    if (fresh !== undefined && this.ports.nowMs() - fresh.at < TEST_FRESH_MS) return fresh.state;
    return await this.test(hosts);
  }

  /** The test again, whatever the last one said (the 30 s re-test while offline). */
  async retest(hosts: readonly string[]): Promise<Online> {
    return await this.test(hosts);
  }

  /** Whether the machine reads offline now, from what is stored and the last test (no new test). */
  async isOffline(): Promise<boolean> {
    return openOutage(await this.ports.store.read().catch(() => [])) !== undefined;
  }

  private test(hosts: readonly string[]): Promise<Online> {
    this.running ??= this.run(hosts).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(hosts: readonly string[]): Promise<Online> {
    if (hosts.length === 0) return 'unknown';
    const answers = await Promise.all(hosts.map(async host => await this.ports.probe(host).catch(() => undefined)));
    const state: Online = answers.includes(true) ? 'online' : answers.every(a => a === false) ? 'offline' : 'unknown';
    if (state === 'unknown') return state;
    this.fresh = { at: this.ports.nowMs(), state };
    try {
      const outages = await this.ports.store.read();
      const open = openOutage(outages) !== undefined;
      if (state === 'offline' && !open) {
        await this.ports.store.write(beginOutage(outages, this.ports.nowMs()));
        this.ports.journal('warden.outage_began', { hosts: hosts.length });
      } else if (state === 'online' && open) {
        await this.ports.store.write(endOutage(outages, this.ports.nowMs()));
        this.ports.journal('warden.outage_ended', { hosts: hosts.length });
      }
    } catch {
      this.ports.journal('warden.outage_not_stored', { state });
    }
    return state;
  }
}
