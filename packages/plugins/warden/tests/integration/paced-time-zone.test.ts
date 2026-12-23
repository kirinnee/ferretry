/**
 * The zone the owner's device reported reaches the Warden's own message about a paced cap, through the real Warden on a host:
 * a stand-in plays Usage (it answers `reminderTimeZone`), the hour's share of the investigation cap is spent, and the refusal
 * to investigate says when it is back in THAT zone. Usage off, or a read that throws: UTC, named, never an error.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '../../../../core/vault/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '../../../logins/contract/testing/index.ts';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { WARDEN_STATE } from '../../contract/index.ts';
import warden from '../../daemon/index.ts';
import { wardenAsks } from '../support/asks.ts';

const NOW = '2026-11-07T13:00:00.000Z';

/** A plugin standing where Usage stands: it answers only what the Warden reads of it. */
const usageStandIn = (zone: () => Promise<string | undefined>) =>
  implementDaemon(
    definePlugin({
      id: 'usage',
      title: 'Usage stand-in',
      version: '1.0.0',
      api: 5,
      core: false,
      kinds: [],
      provides: { usage: UsagePort },
    }),
    {
      build: () => ({
        provides: { usage: { headroomPercent: async () => undefined, reminderTimeZone: zone } as never },
      }),
    },
  );

async function refusal(zone: (() => Promise<string | undefined>) | undefined): Promise<string> {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('s1'), name: 's1', mode: 'auto', state: 'working', login: 'work' });
  const { asks } = wardenAsks();
  // The machine's default runtime is the investigation login: one that can launch, on the login `work`.
  const runtimes = fakeRuntimes();
  const id = RuntimeIdSchema.parse('claude-default');
  runtimes.setRuntimes(
    [{ id, harness: 'claude-code', login: 'work', profile: 'default', launch: { available: true } }],
    id,
  );
  runtimes.setCatalog([
    {
      id: 'rt-1',
      name: 'claude-default',
      wrapper: 'claude-default',
      harness: 'claude',
      credential: { id: 'work' },
    } as never,
  ]);
  const host = await testHost({
    plugins: zone === undefined ? [warden] : [usageStandIn(zone), warden],
    clock: fixedClock(NOW),
    fakes: {
      ferrets,
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
      asks,
    },
    uses: { runtimes, accounts: { ownerHold: () => false }, asks },
    config: { 'warden.yaml': { enabled: true } },
  });
  try {
    // $0.60 spent this hour on investigations: past the $0.50 hourly share of the $2 day.
    host.state('warden').plant(
      WARDEN_STATE,
      JSON.stringify({
        format: 1,
        investigations: [
          {
            id: 'r',
            state: 'done',
            scope: 'fleet',
            origin: 'sweep',
            startedAt: NOW,
            reportPath: '/r.md',
            costUsd: 0.6,
          },
        ],
      }),
    );
    const answer = await host.request('POST', '/v1/warden/investigate', {
      body: { ferret: 's1' },
      as: owner(),
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
    return `${answer.status} ${JSON.stringify(answer.json())}`;
  } finally {
    await host.stop();
  }
}

describe('a paced cap is said in the owner’s zone', () => {
  test('the owner’s reported zone words when the hour’s share is back', async () => {
    expect(await refusal(async () => 'America/Los_Angeles')).toContain('Try again at Sat 6:00 AM PST.');
  });

  test('Usage off, no zone known or a read that throws: UTC, named, never an error', async () => {
    expect(await refusal(undefined)).toContain('Try again at Sat 2:00 PM UTC.');
    expect(await refusal(async () => undefined)).toContain('Try again at Sat 2:00 PM UTC.');
    expect(
      await refusal(async () => {
        throw new Error('usage is not answering');
      }),
    ).toContain('Try again at Sat 2:00 PM UTC.');
  });
});
