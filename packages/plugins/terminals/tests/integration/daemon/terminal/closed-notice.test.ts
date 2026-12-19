import { describe, it } from 'bun:test';
import should from 'should';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeInputHolds, FakeRedaction } from '@ferretry/core-vault/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { type TestCaller, testHost } from '@ferretry/kernel/testing';
import { conversationFor } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { buildTerminals } from '../../../../daemon/index.ts';
import manifest from '../../../../manifest.ts';
import { unarmedHostFacts } from '../../../support/daemon/host-facts.ts';
import {
  ALL_ON,
  FakeTerminalRuntime,
  FERRET,
  fakeFerrets,
  fakeVault,
  ferretSummary,
  ScriptedTmux,
} from '../../../support/daemon/half.ts';

type Caller = 'owner' | 'device' | 'ferret';
const STANDINGS: Readonly<Record<Caller, () => CallStanding>> = {
  owner: () => ownerStanding(),
  device: () => deviceStanding('device-1', undefined, true),
  ferret: () => ferretStanding(FERRET),
};
const AS: Readonly<Record<Caller, TestCaller>> = {
  owner: { kind: 'owner' },
  device: { kind: 'device', holder: 'device-1' },
  ferret: { kind: 'ferret', id: FERRET },
};
const BASE = `/v1/ferrets/${FERRET}/terminals`;

/** Terminals' real daemon half behind the real route, with the Mailbox as Conversation's contract fake bound as the plugin. */
async function start(state: 'working' | 'stopped' = 'working') {
  const runtime = new FakeTerminalRuntime();
  const mailbox = fakeConversation();
  let caller: Caller = 'owner';
  const plugin = implementDaemon(manifest, {
    build: ctx =>
      buildTerminals(ctx, {
        realPath: async path => path,
        tmux: new ScriptedTmux(),
        socketPath: '/state/terminals/tmux.sock',
        runtime,
      }),
  });
  const host = await testHost({
    hostFacts: unarmedHostFacts,
    plugins: [plugin],
    fakes: { ferrets: fakeFerrets([{ ...ferretSummary(), state } as never]), vault: fakeVault([]) },
    uses: { agentControl: ALL_ON, conversation: conversationFor('terminals', mailbox) },
    gate: new StandInAdmission(() => STANDINGS[caller]()),
    holds: new FakeInputHolds().holds,
    redaction: new FakeRedaction(new Map()),
  });
  const call = async (method: string, path: string, as: Caller, body?: unknown) => {
    caller = as;
    return await host.request(method, path, { ...(body === undefined ? {} : { body }), as: AS[as] });
  };
  const open = async (as: Caller, name: string): Promise<string> => {
    const made = await call('POST', BASE, as, { name });
    should(made.status).equal(201);
    return (JSON.parse(made.body) as { id: string }).id;
  };
  const inbox = async () => (await mailbox.sends(FERRET)).sends;
  return { call, open, inbox, runtime };
}

describe('closing a terminal a ferret opened (the real route, the Mailbox beside it)', () => {
  it('should leave exactly one "The owner closed your terminal" entry in the ferret\'s mailbox when the owner closes it', async () => {
    const { call, open, inbox } = await start();
    const id = await open('ferret', 'dev');

    const closed = await call('DELETE', `${BASE}/${id}`, 'owner');

    should(closed.status).equal(200);
    const sent = await inbox();
    should(sent.map(entry => entry.message)).deepEqual(['The owner closed your terminal dev.']);
    should(sent[0]?.senderKind).equal('daemon');
  });

  it('should say the same for a device of the owner, and never twice when the close is repeated', async () => {
    const { call, open, inbox } = await start();
    const id = await open('ferret', 'dev');

    const first = await call('DELETE', `${BASE}/${id}`, 'device');
    const again = await call('DELETE', `${BASE}/${id}`, 'owner');
    const third = await call('DELETE', `${BASE}/${id}`, 'device');

    should([first.status, again.status, third.status]).deepEqual([200, 404, 404]);
    should(await inbox()).have.length(1);
  });

  it('should say nothing when the ferret closes its own terminal', async () => {
    const { call, open, inbox } = await start();
    const id = await open('ferret', 'dev');

    const closed = await call('DELETE', `${BASE}/${id}`, 'ferret');

    should(closed.status).equal(200);
    should(await inbox()).be.empty();
  });

  it('should say nothing when the owner closes a terminal the owner opened', async () => {
    const { call, open, inbox } = await start();
    const id = await open('device', 'mine');

    const closed = await call('DELETE', `${BASE}/${id}`, 'owner');

    should(closed.status).equal(200);
    should(await inbox()).be.empty();
  });

  it('should close the terminal and say nothing to a ferret that has already stopped', async () => {
    const { call, open, inbox, runtime } = await start('stopped');
    const id = await open('ferret', 'dev');

    const closed = await call('DELETE', `${BASE}/${id}`, 'owner');

    should(closed.status).equal(200);
    should(runtime.records).be.empty();
    should(await inbox()).be.empty();
  });
});
