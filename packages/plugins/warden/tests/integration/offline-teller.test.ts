import { expect, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import tellerFeature from '../../daemon/features/020-lead-teller.feature.ts';
import offlineFeature from '../../daemon/features/190-offline.feature.ts';
import { createWardenShared } from '../../daemon/features/shared.ts';
import { StateLeadTold } from '../../daemon/adapters/state-store.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { wardenAsks } from '../support/asks.ts';
import { NETWORKS, providerNetwork } from '../support/offline.ts';

for (const network of NETWORKS)
  for (const led of [false, true])
    it(`the teller binds to the later outage feature: ${network}, led=${led}`, async () => {
      const fake = fakeKernel({ config: wardenConfig({ enabled: true }) });
      const ferrets = new FakeFerrets();
      ferrets.add({
        id: ferretId('child'),
        mode: 'auto',
        state: 'stopped',
        stateAt: '2026-12-20T18:00:00.000Z' as never,
        ...(led ? { parent: ferretId('lead') } : {}),
      });
      if (led) ferrets.add({ id: ferretId('lead'), mode: 'auto', state: 'idle' });
      const conversation = fakeConversation();
      const { asks } = wardenAsks();
      const context = createWardenShared({
        kernel: { ...fake.kernel, fetch: providerNetwork(network) },
        ferrets,
        conversation,
        asks,
        accounts: () => ({ ownerHold: () => false }) as never,
        usage: () => undefined,
        board: () => undefined,
      });
      tellerFeature.register(context);
      const armed = offlineFeature.register(context).arm!(() => false);
      try {
        const memory = new StateLeadTold(fake.kernel.state);
        const before = await memory.read();
        await context.late.leadTeller.tell({
          sessionId: 'child',
          causeKey: 'death',
          cause: {
            kind: 'died',
            dying: 'terminal gone',
            diedAt: '2026-12-20T18:00:00.000Z',
            outcome: { status: 'left', why: { code: 'hourly_cap', times: 3, cap: 3 } },
          },
        });
        await context.late.leadTeller.reconcile();
        const sends = (await conversation.sends(ferretId('lead'))).sends;
        const notes = await findAll(asks, { state: ['open'] });
        expect(sends.length + notes.length).toBe(network === 'refused' ? 0 : 1);
        if (network === 'refused') expect(await memory.read()).toEqual(before);
      } finally {
        armed?.stopTick?.();
      }
    });
