import { TEST_FRESH_MS } from './outage.ts';

/** Warms the provider verdict before a conditional key; confirmation reads it without provider I/O. */
export class OfflineCache {
  private verdict: { readonly offline: boolean; readonly at: number } | undefined;

  constructor(
    private readonly ports: {
      offlineNow(): Promise<boolean>;
      nowMs(): number;
    },
  ) {}

  async offlineNow(): Promise<boolean> {
    const offline = await this.ports.offlineNow().catch(() => false);
    this.verdict = { offline, at: this.ports.nowMs() };
    return offline;
  }

  /** An absent or expired answer is unknown: it never blocks a key or starts a probe. */
  offlineCached(): boolean {
    return this.verdict !== undefined && this.ports.nowMs() - this.verdict.at < TEST_FRESH_MS && this.verdict.offline;
  }
}
