import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePort, SyncObjects, type SyncSource } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { FerretFiles, type FerretRecord, FleetRowSchema, toFleetRow } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * THE SYNCED OBJECTS SAY WHAT `GET /v1/ferrets` SAYS. For one daemon, every row of `fleet:rows` and every `ferret:<id>` is
 * compared with what the list (and the single-ferret read) answers for the same ferret, field by field. A field a row
 * leaves out must be one the contract declares left out (a field the row has no place for, or a usual value); a field the
 * row carries must be equal. This is the test that would have caught a pin that the list stamps and the synced rows did not.
 */

const SyncProbe = definePort<{ sources(): readonly SyncSource[] }>('fleet-sync-probe');
const probe = implementDaemon(
  definePlugin({
    id: 'fleet-sync-probe',
    title: 'Sync probe',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    provides: { probe: SyncProbe },
    hooks: { offers: [{ hook: SyncObjects }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: { sources: () => ctx.hooks.contributions(SyncObjects).map(contribution => contribution.item) },
      },
    }),
  },
);

const record = (id: string, over: Partial<FerretRecord> = {}): FerretRecord =>
  ({
    format: 1,
    id: ferretId(id),
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: `/work/${id}`,
    state: 'working',
    createdAt: T0,
    stateAt: T0,
    ...over,
  }) as FerretRecord;

async function host(records: readonly FerretRecord[]): Promise<TestHost> {
  const first = await testHost({
    everyDirectory: true,
    plugins: [ferrets, probe],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  for (const each of records) first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await first.restart();
}

type Json = Record<string, unknown>;

/** Lets the pins load and the coalesced refresh run: the first read asks for the pins, the clock tells the objects. */
async function settled(h: TestHost, read: () => unknown): Promise<void> {
  read();
  await h.settle();
  await h.clock.advance?.(100);
  await h.settle();
}

describe('the synced objects against GET /v1/ferrets', () => {
  const records = [
    record('lead'),
    record('helper', { parent: ferretId('lead'), role: 'helper' }),
    record('done', { state: 'stopped' }),
    record('mine', { mode: 'interactive', birth: 'person' } as Partial<FerretRecord>),
  ];

  async function compare(h: TestHost): Promise<void> {
    const { sources } = h.provided(SyncProbe);
    const all = sources();
    const fleet = all.find(source => source.kind === 'fleet') as SyncSource;
    const status = all.find(source => source.kind === 'ferret') as SyncSource;
    const listed = (await h.request('GET', '/v1/ferrets')).json<Json[]>();
    const rows = (fleet.snapshot('fleet:rows', 100_000)?.page ?? {}) as Record<string, Json>;
    expect(Object.keys(rows).sort()).toEqual(listed.map(ferret => String(ferret.id)).sort());
    for (const ferret of listed) {
      const id = String(ferret.id);
      const row = rows[id] as Json;
      // every field the row carries is what the list says
      for (const [key, value] of Object.entries(row)) {
        if (key === 'waiting') continue;
        expect([key, value]).toEqual([key, ferret[key]]);
      }
      // a field the row leaves out is one the contract leaves out, or a usual value
      const declared = new Set(Object.keys(FleetRowSchema.shape));
      for (const key of Object.keys(ferret)) {
        if (key in row || key === 'id') continue;
        const implied = ferret.mode === 'interactive' ? 'person' : 'agent';
        const usual = (key === 'mode' && ferret[key] === 'auto') || (key === 'birth' && ferret[key] === implied);
        expect([key, declared.has(key) && !usual]).toEqual([key, false]);
      }
      // the single-ferret object is the whole summary the single read answers, less what only a read can know
      const one = (await h.request('GET', `/v1/ferrets/${id}`)).json<Json>();
      const synced = (status.snapshot(`ferret:${id}`, 100_000)?.page ?? {}) as Json;
      expect(synced.pinnedAt).toEqual(one.pinnedAt);
      for (const [key, value] of Object.entries(synced)) expect([key, value]).toEqual([key, one[key]]);
      for (const key of Object.keys(one)) if (!(key in synced)) expect(['outdated', 'observedModel']).toContain(key);
      // and the row is the contract's own row of the summary the list answered
      expect(row).toEqual(JSON.parse(JSON.stringify(toFleetRow(ferret as never))));
    }
  }

  test('with nothing pinned, then with a pin made, and again once it is taken back', async () => {
    const h = await host(records);
    const { sources } = h.provided(SyncProbe);
    await settled(h, () => {
      for (const source of sources()) source.head('fleet:rows');
    });
    await compare(h);
    expect((await h.request('POST', '/v1/ferrets/done/pin')).status).toBe(200);
    await settled(h, () => undefined);
    await compare(h);
    const pinned = (await h.request('GET', '/v1/ferrets')).json<Json[]>().find(ferret => ferret.id === 'done');
    expect(pinned?.pinnedAt).toBeDefined();
    expect((await h.request('POST', '/v1/ferrets/done/unpin')).status).toBe(200);
    await settled(h, () => undefined);
    await compare(h);
  });
});
