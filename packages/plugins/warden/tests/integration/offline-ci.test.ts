import { expect, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeCiRuns } from '@ferretry/plugin-pulls/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { CI_WAITS_REF } from '../../daemon/lib/ci-waits.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { wardenAsks } from '../support/asks.ts';
import { PROJECT } from '../support/board.ts';
import { check } from '../support/ci.ts';
import { NETWORKS, providerNetwork } from '../support/offline.ts';

for (const network of NETWORKS)
  it('CI read passes through late.outage: ' + network, async () => {
    const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-21T20:00:00.000Z' });
    const ferrets = new FakeFerrets();
    Object.assign(ferrets, { rosterComplete: async () => true });
    ferrets.add({ id: ferretId('lead'), mode: 'auto', state: 'working' });
    ferrets.add({ id: ferretId('child'), mode: 'auto', state: 'working', parent: ferretId('lead') });
    for (const id of ['lead', 'child']) ferrets.setPrompt(ferretId(id), { turnState: 'working' });
    const ci = fakeCiRuns([
      { target: { pr: 7 }, answer: { kind: 'read', sha: 'a'.repeat(40), checks: [check('unit', 'passed')] } },
    ]);
    const { asks } = wardenAsks();
    const board = {
      cardsPage: async () => ({
        cards: [
          {
            id: 'F1',
            projectId: PROJECT,
            owner: 'lead',
            assignee: 'child',
            links: {
              prs: [
                { url: 'https://github.com/o/r/pull/7', number: 7, repo: 'o/r', state: 'open', baseRefName: 'main' },
              ],
              docs: [],
            },
          },
        ],
        nextCursor: null,
      }),
    };
    const subsystem = createWardenSubsystem({
      kernel: { ...fake.kernel, fetch: providerNetwork(network) },
      ferrets,
      conversation: fakeConversation(),
      asks,
      accounts: () => ({ ownerHold: () => false }) as never,
      usage: () => undefined,
      board: () => board as never,
      pulls: () => ci.port as never,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals(),
    });
    const memory = new StateMachineMembers(fake.kernel.state, CI_WAITS_REF);
    const before = await memory.read();
    const stop = subsystem.arm();
    try {
      for (let tick = 0; tick < 8; tick++) {
        await fake.clock.advance(30_000);
        for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve, 2));
      }
      if (network === 'refused') {
        expect(ci.asked).toEqual([]);
        expect(await memory.read()).toEqual(before);
      } else expect(ci.asked.length).toBeGreaterThan(0);
    } finally {
      stop();
    }
  });
