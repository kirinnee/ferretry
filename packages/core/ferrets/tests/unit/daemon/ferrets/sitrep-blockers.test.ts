import { expect, test } from 'bun:test';
import type { AskFindQuery, AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ok } from '@ferretry/std';
import type { FerretRecord } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { type FerretsPorts, FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';

const record: FerretRecord = {
  format: 1,
  id: ferretId('f1'),
  name: 'f1',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'working',
  createdAt: T0,
  stateAt: T0,
};

/** The real service over the real registry, asking the given Asks. */
function service(asks: Pick<AsksApiV2, 'find' | 'standingItems'>) {
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => ferretId('unused'),
    newName: () => 'unused',
    save: async () => {},
    saveTokens: async () => {},
    harness: () => new FakeHarness(),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks,
  };
  return new FerretsService(new FerretRegistry([record]), new FerretTokenDirectory(), ports);
}

test("a sitrep's blockers are the ferret's open asks, by their machine ids", async () => {
  const store = new StubAsksV2Store();
  const asks = store.view('plugin-a');
  const first = await asks.raise(
    {
      kind: 'task',
      title: 'Pick one',
      why: 'x',
      about: { kind: 'ferret', ref: 'f1' },
      raisedBy: 'daemon',
    },
    { requestId: 'r1', raiseKey: 'k1' },
  );
  await asks.raise(
    { kind: 'task', title: 'Elsewhere', why: 'x', about: { kind: 'ferret', ref: 'f2' }, raisedBy: 'daemon' },
    { requestId: 'r2', raiseKey: 'k2' },
  );
  const sitrep = await service(asks).sitrep(ferretId('f1'));
  expect(sitrep?.blockers).toEqual([first as string]);
});

test('a topic is what stays true, never a blocker', async () => {
  const rows = [
    { id: 'A1', type: 'topic' },
    { id: 'A2', type: 'agenda' },
  ] as AskRow[];
  const asks: Pick<AsksApiV2, 'find'> = {
    find: async query => ({
      v: 1,
      entity: 'ask',
      rows: rows.filter(row => query.type?.includes(row.type) ?? true),
      next: null,
      version: 1,
      indexedAt: '2026-12-09T00:00:00.000Z',
    }),
  };
  expect((await service(asks).sitrep(ferretId('f1')))?.blockers).toEqual(['A2']);
  // One that is asked with another ferret's open one is not open itself, and its ferret waits for that answer.
  const joined = { ...asks, standingItems: async (ferret: string) => (ferret === 'f1' ? ['A9' as never] : []) };
  expect((await service(joined).sitrep(ferretId('f1')))?.blockers).toEqual(['A2', 'A9']);
});

test("a sitrep reads ONE bounded page of the ferret's open asks, never its whole board", async () => {
  const queries: AskFindQuery[] = [];
  const rows = Array.from({ length: 50 }, (_, n) => ({ id: `A${String(n + 1)}` }) as AskRow);
  const asks: Pick<AsksApiV2, 'find'> = {
    find: async query => {
      queries.push(query);
      return { v: 1, entity: 'ask', rows, next: 'more', version: 1, indexedAt: '2026-12-09T00:00:00.000Z' };
    },
  };
  const sitrep = await service(asks).sitrep(ferretId('f1'));
  expect(queries).toHaveLength(1);
  expect(queries[0]).toMatchObject({ in: 'ferret:f1', state: ['open'], limit: 50 });
  expect(sitrep?.blockers).toHaveLength(50);
});
