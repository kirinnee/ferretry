/** GET /v1/usage/system over the REAL Usage daemon half: who may read it, and an answer built from what the ports hold. */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { SystemViewSchema } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

const AT = '2026-12-22T18:40:00.000Z';

async function boot() {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('nora'), state: 'working', name: 'nora' });
  const withQueue = Object.assign(ferrets, {
    rosterComplete: async () => true,
    waitingRestarts: async () => [{ id: 'nora', since: AT, reason: 'mid-turn' as const, onlyIfOutdated: false }],
  });
  const terminals = {
    ferretMemory: async () => ({
      known: true as const,
      at: AT,
      fleetSlowed: false,
      rows: [{ ferret: 'nora', bytes: 5_000, capBytes: null, slowed: false }],
      stopped: [],
    }),
  };
  return await testHost({
    plugins: [usage],
    clock: fixedClock(AT),
    fakes: {
      ferrets: withQueue,
      conversation: fakeConversation(),
      logins: fakeLogins(),
      vault: new FakeVault(),
    },
    uses: { terminals },
  });
}

const owner = { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] } as const;

test('a person reads the machine from the ports; a ferret and a device without the grant are refused', async () => {
  const h = await boot();
  try {
    const answer = await h.request('GET', '/v1/usage/system', { as: owner });
    expect(answer.status).toBe(200);
    const view = SystemViewSchema.parse(answer.json());
    // A test host runs no machine meter: the kernel cannot tell, so the headline says so and never "All fine".
    expect(view.hold).toBeNull();
    expect(view.headline.kind).toBe('unknown');
    expect(view.ferrets).toMatchObject({
      known: true,
      rows: [{ id: 'nora', name: 'nora', memoryBytes: 5_000, capBytes: null }],
    });
    expect(view.waiting.restarts).toEqual([{ id: 'nora', name: 'nora', reason: 'mid-turn', since: AT }]);
    expect((await h.request('GET', '/v1/usage/system', { as: { kind: 'ferret', id: 'nora' } })).status).toBe(403);
    expect((await h.request('GET', '/v1/usage/system', { as: { ...owner, capabilities: [] } })).status).toBe(403);
  } finally {
    await h.stop();
  }
});

test('the daemon keeps one row of the last hour for each run of the 30-second job, and a reading it did not have is null', async () => {
  const h = await boot();
  try {
    await h.runJob('usage-system-history');
    await h.runJob('usage-system-history');
    const view = SystemViewSchema.parse((await h.request('GET', '/v1/usage/system', { as: owner })).json());
    expect(view.history).toEqual([
      { at: AT, load: null, memoryFree: null, diskFree: null },
      { at: AT, load: null, memoryFree: null, diskFree: null },
    ]);
  } finally {
    await h.stop();
  }
});
