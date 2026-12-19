import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * PERF PR 5 — the two Mailbox reads the chat holds on the device (the send ledger and the queue), and only those, are
 * `keep: true` and not `noStore` (`packages/app/src/client/held-routes.ts` refuses a route that is either).
 */

describe('what the chat holds on the device from the Mailbox', () => {
  const routes = manifest.actions.routes;
  const KEPT = ['GET /v1/ferrets/:ferretId/sends', 'GET /v1/ferrets/:ferretId/queue'];

  test('the ledger and the queue are kept, not noStore, and built under the secrets guard', () => {
    for (const key of KEPT) {
      const route = routes.find(candidate => candidate.key === key);
      expect(route?.keep).toBe(true);
      expect(route?.noStore).not.toBe(true);
      expect(route?.guard).toBe('secrets');
    }
  });

  test('no other Mailbox read is kept: a send, a retry, a hand-off or a single send record is never held', () => {
    const kept: string[] = routes.filter(route => route.keep === true).map(route => route.key);
    expect(kept).toEqual(KEPT);
  });
});
