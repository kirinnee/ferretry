/**
 * HOW FAST the first open of a 60-member pack is, on the machine it runs on: the whole answer inside the 1 s the Context view
 * promises, and no single stretch of folding holding the daemon's one thread for long (a real read waits on the disk, so the
 * loop answers others in between). The rig and what is asserted about the answer's content are in tests/integration.
 */
import { describe, expect, test } from 'bun:test';
import type { ContextAnalysis } from '../../contract/index.ts';
import { bootPack, MEMBERS, TURNS } from '../integration/support/context-pack-rig.ts';

const BUDGET_MS = 1_000;
/** No single stretch of folding may hold the daemon's one thread longer than this. */
const HOLD_MS = 250;

describe('the first open of a pack of 60, timed', () => {
  test('answers inside one second without holding the event loop', async () => {
    const h = await bootPack();
    // The longest stretch the event loop was held while the pack folded: a 1 ms timer that fires late says so.
    let last = performance.now();
    let longestHold = 0;
    const watch = setInterval(() => {
      const now = performance.now();
      longestHold = Math.max(longestHold, now - last);
      last = now;
    }, 1);
    const started = performance.now();
    const answered = await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'pack' } });
    const elapsed = performance.now() - started;
    clearInterval(watch);
    longestHold = Math.max(longestHold, performance.now() - last);
    const view = await answered.json<ContextAnalysis>();
    console.info(
      `first open, ${String(MEMBERS)} members x ${String(TURNS)} turns: ${elapsed.toFixed(0)} ms; longest hold of the event loop: ${longestHold.toFixed(0)} ms`,
    );
    expect(view.members).toHaveLength(MEMBERS);
    expect(elapsed).toBeLessThan(BUDGET_MS);
    expect(longestHold).toBeLessThan(HOLD_MS);
    const again = performance.now();
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'pack' } });
    console.info(`second open: ${(performance.now() - again).toFixed(0)} ms`);
    await h.stop();
  });
});
