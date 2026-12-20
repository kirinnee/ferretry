import { describe, expect, test } from 'bun:test';
import type { AskFindQuery, AskFull, AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { AsksOpenNeeds } from '../../daemon/adapters/asks-needs.ts';
import { openNeeds } from '../../daemon/lib/need-list.ts';
import { needKey } from '../../daemon/lib/need-key.ts';
import { toolRoutes } from '../../daemon/routes.ts';
import { ID_A } from './support.ts';

const GONE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AT = '2026-12-20T10:00:00.000Z';

type Ask = Pick<AskFull, 'id' | 'state' | 'at'> & Partial<AskFull> & { readonly raiser: string };

/** Asks as far as the list reads it: two pages of rows, and each ask shown by id. */
function asksWith(pages: readonly (readonly Ask[])[]) {
  const queries: AskFindQuery[] = [];
  const shown: string[] = [];
  const api = {
    find: async (query: AskFindQuery) => {
      queries.push(query);
      const at = query.cursor === undefined ? 0 : Number(query.cursor);
      return {
        v: 1,
        entity: 'ask',
        rows: (pages[at] ?? []) as unknown as AskRow[],
        next: at + 1 < pages.length ? String(at + 1) : null,
        version: 1,
        indexedAt: AT,
      };
    },
    show: async (id: string) => {
      shown.push(id);
      return pages.flat().find(ask => ask.id === id) as unknown as AskFull | undefined;
    },
  } as unknown as Pick<AsksApiV2, 'find' | 'show'>;
  return { api, queries, shown };
}

const need = (id: string, extra: Partial<Ask> = {}): Ask => ({
  id: id as AskFull['id'],
  state: 'open',
  at: AT,
  raiser: 'tools',
  from: 'mira',
  why: 'mira says: the owner’s words stay on the ask',
  raiseKey: needKey(ID_A, 'jq', 1),
  ...extra,
});

describe('the tool requests still open', () => {
  test('lists this plugin’s own open asks across pages, by names only', async () => {
    const asks = asksWith([
      [need('A1'), need('A2', { raiser: 'warden' })],
      [
        need('A3', { from: undefined, raiseKey: needKey(GONE, 'yq', 2) }),
        need('A4', { state: 'answered' }),
        need('A5', { raiseKey: 'something:else' }),
      ],
    ]);
    const rows = await openNeeds({
      projects: async () => [{ id: ID_A, name: 'ferretry', path: '/work/ferretry' }],
      asks: new AsksOpenNeeds(asks.api, 'tools'),
    });
    expect(rows).toEqual([
      { ask: 'A1', tool: 'jq', project: { id: ID_A, name: 'ferretry' }, ferret: 'mira', at: AT },
      { ask: 'A3', tool: 'yq', project: { id: GONE, name: GONE }, at: AT },
    ]);
    expect(JSON.stringify(rows)).not.toContain('owner’s words');
    // Another raiser's ask is never even opened.
    expect(asks.shown).not.toContain('A2');
    expect(asks.queries.map(query => [query.state, query.type, query.in, query.limit])).toEqual([
      [['open'], ['permission'], 'machine', 200],
      [['open'], ['permission'], 'machine', 200],
    ]);
  });

  test('stops at a hundred requests and at five pages', async () => {
    const many = Array.from({ length: 150 }, (_, index) => need(`A${String(index + 1)}`));
    const full = new AsksOpenNeeds(asksWith([many, [need('A999')]]).api, 'tools');
    const rows = await full.open();
    expect(rows).toHaveLength(100);
    const endless = asksWith(Array.from({ length: 9 }, () => []));
    expect(await new AsksOpenNeeds(endless.api, 'tools').open()).toEqual([]);
    expect(endless.queries).toHaveLength(5);
  });

  test('the route answers them in the wire shape', async () => {
    const row = { ask: 'A1', tool: 'jq', project: { id: ID_A, name: 'ferretry' }, ferret: 'mira', at: AT };
    const routes = toolRoutes({} as never, {} as never, {} as never, {} as never, async () => [row]);
    const answer = await routes['GET /v1/tools/needs']!({
      request: {
        method: 'GET',
        path: '/v1/tools/needs',
        query: queryFrom([]),
        headers: headersFrom({}),
      } as unknown as ApiRequest,
    } as never);
    expect(answer.status).toBe(200);
    expect(JSON.parse(String(answer.body))).toEqual({ needs: [row] });
  });
});
