/**
 * Work wiring E22 (realworld: it holds a wall-clock bound): `POST /v1/search/related` (the check `fy task create` runs before every create) has ONE deadline, like a search.
 * Over the real Asks worker, the real `AskSearch` and the real `buildSearch`: a hung lineage read (`mayTouch`) or a hung saved-secrets
 * version does not hold the check past its budget, and an ask that could not be read in time is not offered (the safe side).
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { AskSearch } from '../../../../../core/asks/daemon/find/search.ts';
import { asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { SECRET, seed } from '../../../../../core/asks/tests/support/daemon/find-rig.ts';
import { vaultLikeRedaction } from '../../../../../core/asks/tests/support/daemon/vault-like-scope.ts';
import { buildSearch } from '../../../../conversation/daemon/search/index.ts';

const rig = await asksRig({ secrets: [SECRET] });
afterAll(async () => await rig.dispose());

const NOW_MS = Date.parse('2026-12-10T12:00:00.000Z');
const clock = {
  now: () => new Date(NOW_MS).toISOString(),
  nowMs: () => Date.now(),
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
const as = (ferret: string, call: object = {}) => ({ ...call, credential: { tokenClass: 'ferret', ferret } }) as never;

describe('the related check answers inside its budget whatever a store does', () => {
  for (const hung of ['lineage', 'saved version'] as const) {
    test(`a hung ${hung} does not hold the check, and a late ask is not offered`, async () => {
      const title = `zebrafin own ask ${hung}`;
      const own = (await seed(rig, 1, () => ({ title, raisedBy: 'agent', from: 'sub' })))[0];
      let hang = false;
      const base = vaultLikeRedaction([SECRET]);
      const search = new AskSearch({
        store: rig.store(),
        clock,
        redaction: {
          ...base,
          saved: {
            ...base.saved,
            version: async () => {
              if (hang && hung === 'saved version') await new Promise(() => undefined);
              return await base.saved.version();
            },
          },
        } as never,
        reach: {
          mayTouch: async (caller: string, target: string) => {
            if (hang && hung === 'lineage') await new Promise(() => undefined);
            return caller === target;
          },
          startedByWarden: async () => false,
        } as never,
      });
      search.kick();
      await search.settled();
      const lines = buildSearch({
        asks: {
          ...rig.service().view('plugin-a'),
          search: (q: Parameters<AskSearch['search']>[0], o: Parameters<AskSearch['search']>[1]) => search.search(q, o),
        } as never,
        redaction: vaultLikeRedaction([SECRET]) as never,
        now: () => NOW_MS,
        warn: () => undefined,
      });
      const related = async () =>
        JSON.parse(
          (
            await lines.routes['POST /v1/search/related'](
              as('sub', {
                request: {
                  query: new Map(),
                  headers: new Map(),
                  text: async () => JSON.stringify({ kind: 'ask', title, ask: 'zebrafin' }),
                },
                params: new Map(),
              }),
            )
          ).body,
        ) as { matches: { hit: { id: string } }[] };

      // Healthy: the ferret's own ask is offered.
      expect((await related()).matches.map(match => match.hit.id)).toContain(own as string);
      hang = true;
      const started = performance.now();
      const answer = await related();
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(answer.matches.map(match => match.hit.id)).not.toContain(own as string);
    }, 10_000);
  }
});
