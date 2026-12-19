/**
 * WAITS FOR THE OWNER'S PART OF A SIGN-IN TO BE OVER, polling, and gives up at a cap. Used by Browsers to keep a profile's
 * sign-in turn while the owner answers a card or has a page handed over: `open` says whether they are still at it
 * (a question that throws counts as over, so a failure never holds the turn). The cap is Accounts' own hold limit, so
 * this never outlives the turn it protects.
 *
 * It says HOW it ended: `over` (they are done) or `timeout` (the cap, which is NOT their answer and never lets a recovery go on).
 */
export interface SettlePorts {
  readonly open: () => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pollMs: number;
  readonly capMs: number;
}

export async function settledWhen(ports: SettlePorts): Promise<'over' | 'timeout'> {
  for (let waited = 0; waited < ports.capMs; waited += ports.pollMs) {
    if (!(await ports.open().catch(() => false))) return 'over';
    await ports.sleep(ports.pollMs);
  }
  return 'timeout';
}
