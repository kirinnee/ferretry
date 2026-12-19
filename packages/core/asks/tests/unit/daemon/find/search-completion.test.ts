import { describe, expect, test } from 'bun:test';
import { AskSearch, type AskSearchDeps } from '../../../../daemon/find/search.ts';

const row = {
  id: 5002,
  kind: 'yesno',
  state: 'open',
  title: 'Quartz plan',
  why_head: 'Quartz summary',
  summary: '',
  urgency: 1,
  waiting: 'owner',
  snoozed_until: null,
  about_kind: 'machine',
  about_ref: null,
  from_ferret: 'lead',
  raised_by: 'agent',
  raiser: 'lead',
  raised_at: '2026-12-10T12:00:00.000Z',
  closed_at: null,
};
const clock = { now: () => '2026-12-10T12:00:00.000Z', nowMs: () => 0, after: () => () => undefined };

// No elapsed-time races: the fake worker says 24 ms remain after hydration, then gates control each nonworker step.
describe('ordered Ask store completion inside the service deadline', () => {
  for (const blocked of ['first version', 'final version', 'display mask'] as const) {
    test(`awaits the ${blocked} and returns hydrated A5002 with 24 ms remaining`, async () => {
      let left = 1_000;
      let versions = 0;
      let masks = 0;
      let hydrated = false;
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const version = async () => {
        versions++;
        if ((blocked === 'first version' && versions === 1) || (blocked === 'final version' && versions === 2)) {
          entered.resolve();
          await release.promise;
        }
        return 'v1';
      };
      const redaction: AskSearchDeps['redaction'] = {
        read: async use => {
          masks++;
          if (blocked === 'display mask') {
            entered.resolve();
            await release.promise;
          }
          return await use({ text: (text: string) => text } as never);
        },
        saved: { version, read: async use => await use({ text: (text: string) => text } as never) },
      };
      const store: AskSearchDeps['store'] = {
        version: async () => 1,
        writeIndex: async () => {
          throw new Error('a ready index needs no job');
        },
        rows: (async (plan: { sql: string }) => {
          if (plan.sql.includes('asks_fts_state')) return [{ fp: 'v1', stale: 0, dirty: 0 }];
          if (plan.sql.includes('bm25(')) return [{ id: 5002, rank: -1, notice: 0 }];
          hydrated = true;
          left = 24;
          return [row];
        }) as AskSearchDeps['store']['rows'],
      };
      const search = new AskSearch({ store, redaction, clock });
      const response = search.search({ q: 'quartz' }, { deadline: { remainingMs: () => left } });
      await entered.promise;
      expect(hydrated).toBe(blocked !== 'first version');
      release.resolve();
      const answer = await response;
      expect(answer.hits.map(hit => String(hit.ask.id))).toEqual(['A5002']);
      expect(answer.partial).toBe(false);
      expect(versions).toBe(2);
      expect(masks).toBe(1);
    });
  }
});
