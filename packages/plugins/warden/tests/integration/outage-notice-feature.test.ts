import { describe, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The outage item through the real Warden subsystem: both providers refuse, the verdict goes offline and the ledger opens an
 * outage; after 30 minutes ONE quiet item stands on the computer's agenda, a restart in the middle finds the same one, and it
 * closes by itself when a provider answers again.
 */

const TITLE = 'No provider answers';

const world = () => {
  const network = { online: false };
  const fetch: FetchPort = {
    request: async () => {
      if (network.online) return new Response('', { status: 401 });
      throw Object.assign(new Error('connection refused'), { code: 'ConnectionRefused' });
    },
  };
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-22T08:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('nora'), mode: 'auto', state: 'idle' });
  ferrets.add({ id: ferretId('sam'), mode: 'auto', state: 'working' });
  const { asks } = wardenAsks();
  // A restart is a new subsystem over the same state folder, clock and agenda.
  const subsystem = () =>
    createWardenSubsystem({
      kernel: { ...fake.kernel, fetch } as typeof fake.kernel,
      accounts: () => ({ ownerHold: () => false }) as never,
      ferrets,
      conversation: fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never }),
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
  const pass = async (minutes: number): Promise<readonly string[]> => {
    for (let half = 0; half < minutes * 2; half += 1) {
      await fake.clock.advance(30_000);
      for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
    }
    return (await daemonNotices(asks)).map(notice => notice.title);
  };
  return { network, subsystem, pass };
};

describe('the outage item, through the real subsystem', () => {
  it('should say nothing for a short outage, raise ONE item at 30 minutes, keep it over a restart, and close it when it is over', async () => {
    // Arrange
    const { network, subsystem, pass } = world();
    let disarm = subsystem().arm();
    try {
      // Act + Assert: a short outage is nothing
      should(await pass(20)).not.containEql(TITLE);
      // the item stands after 30 minutes
      should(await pass(15)).containEql(TITLE);
      // a restart in the middle: still ONE
      disarm();
      disarm = subsystem().arm();
      const titles = await pass(10);
      should(titles.filter(title => title === TITLE).length).equal(1);
      // it is over: the item closes by itself
      network.online = true;
      should(await pass(3)).not.containEql(TITLE);
    } finally {
      disarm();
    }
  });
});
