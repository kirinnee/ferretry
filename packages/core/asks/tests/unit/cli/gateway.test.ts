import { describe, expect, test } from 'bun:test';
import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { RouteAgendaGateway } from '../../../cli/lib/gateway.ts';
import { agentItem, SESSION, snapshot } from './fixtures.ts';

type Call = { route: string; init?: Parameters<PluginClient['call']>[1] };

const world = (answer: unknown, ownFerretId: string | undefined = undefined) => {
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: Call['init']) => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      return answer;
    },
  } as unknown as PluginClient;
  return { calls, gateway: new RouteAgendaGateway(client, ownFerretId) };
};

const item = agentItem('A1', 'Use the proposed wording?');
const board = snapshot([item]);

describe('RouteAgendaGateway speaks the agenda routes through the plugin client', () => {
  test('snapshot reads a ferret’s board from its own route and the machine’s from the machine route', async () => {
    const ferret = world({ ...board, resolved: [] });
    expect((await ferret.gateway.snapshot(SESSION)).sessionId).toBe(SESSION);
    expect(ferret.calls).toEqual([
      { route: 'GET /v1/ferrets/:ferretId/agenda', init: { params: { ferretId: SESSION } } },
    ]);

    const machine = world({ ...snapshot([], { sessionId: MACHINE_AGENDA_ID }), resolved: [] });
    await machine.gateway.snapshot(MACHINE_AGENDA_ID);
    expect(machine.calls.map(call => call.route)).toEqual(['GET /v1/machine/agenda']);
  });

  test('readItem returns the item asked for from either board', async () => {
    const ferret = world(item);
    expect((await ferret.gateway.readItem(SESSION, 'A1')).id).toBe('A1');
    expect(ferret.calls[0]).toEqual({
      route: 'GET /v1/ferrets/:ferretId/agenda/:id',
      init: { params: { ferretId: SESSION, id: 'A1' } },
    });

    const machine = world(item);
    await machine.gateway.readItem(MACHINE_AGENDA_ID, 'A1');
    expect(machine.calls[0]).toEqual({ route: 'GET /v1/machine/agenda/:id', init: { params: { id: 'A1' } } });
  });

  test('readItem refuses a daemon that answers with another item', async () => {
    const { gateway } = world(item);
    await expect(gateway.readItem(SESSION, 'A2')).rejects.toThrow('daemon returned another agenda item');
  });

  // A human's answer carries one fresh request id per call (docs/agenda.md § One answer, once).
  const ID = { 'x-fy-request-id': expect.any(String) };

  test('apply posts the checked request to the right board and returns the new snapshot', async () => {
    const request = { action: 'dismiss', id: 'A1' } as const;
    const ferret = world({ ...board, resolved: [] });
    expect((await ferret.gateway.apply(SESSION, request)).count).toBe(1);
    expect(ferret.calls[0]).toEqual({
      route: 'POST /v1/ferrets/:ferretId/agenda',
      init: { params: { ferretId: SESSION }, body: request, headers: ID },
    });

    const machine = world({ ...board, resolved: [] });
    await machine.gateway.apply(MACHINE_AGENDA_ID, request);
    expect(machine.calls[0]).toEqual({ route: 'POST /v1/machine/agenda', init: { body: request, headers: ID } });
  });

  test('apply refuses a request the contract does not know, before anything is sent', async () => {
    const { gateway, calls } = world({});
    await expect(gateway.apply(SESSION, { action: 'nonsense' } as never)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test('sendReplies sends a ferret’s held replies, and the machine agenda has none to send', async () => {
    const ferret = world({ ...board, resolved: [] });
    await ferret.gateway.sendReplies(SESSION);
    expect(ferret.calls[0]).toEqual({
      route: 'POST /v1/ferrets/:ferretId/agenda/replies',
      init: { params: { ferretId: SESSION }, body: {}, headers: ID },
    });

    const machine = world({});
    await expect(machine.gateway.sendReplies(MACHINE_AGENDA_ID)).rejects.toThrow(
      'the machine agenda has no held replies to send',
    );
    expect(machine.calls).toEqual([]);
  });

  test('a ferret never touches the machine agenda: it is the owner’s', async () => {
    const { gateway, calls } = world({}, SESSION);
    const owners = "the machine agenda is the owner's; ask them";
    await expect(gateway.snapshot(MACHINE_AGENDA_ID)).rejects.toThrow(owners);
    await expect(gateway.readItem(MACHINE_AGENDA_ID, 'A1')).rejects.toThrow(owners);
    await expect(gateway.apply(MACHINE_AGENDA_ID, { action: 'dismiss', id: 'A1' })).rejects.toThrow(owners);
    await expect(gateway.sendReplies(MACHINE_AGENDA_ID)).rejects.toThrow(owners);
    expect(calls).toEqual([]);
  });
});

describe('RouteAgendaGateway is exactly-once (CORE-6b r1 B3)', () => {
  const refusal = (code: string) => Object.assign(new Error(`the daemon said ${code}`), { status: 409, code });
  const scripted = (post: () => unknown) => {
    const calls: Call[] = [];
    const said: string[] = [];
    const client = {
      call: async (route: string, init?: Call['init']) => {
        calls.push({ route, ...(init === undefined ? {} : { init }) });
        return route.startsWith('POST') ? post() : { ...board, resolved: [] };
      },
    } as unknown as PluginClient;
    return {
      calls,
      said,
      gateway: new RouteAgendaGateway(
        client,
        undefined,
        sentence => said.push(sentence),
        async () => undefined,
      ),
    };
  };

  test('a 409 in_flight waits and sends the SAME request id again', async () => {
    let first = true;
    const { gateway, calls } = scripted(() => {
      if (first) {
        first = false;
        throw refusal('in_flight');
      }
      return { ...board, resolved: [] };
    });
    await gateway.apply(SESSION, { action: 'dismiss', id: 'A1' });
    const ids = calls.filter(call => call.route.startsWith('POST')).map(call => call.init?.headers);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toEqual(ids[1]);
  });

  test('a 409 outcome_unknown reads the board the daemon names, says so, and sends no new id', async () => {
    const { gateway, calls, said } = scripted(() => {
      throw refusal('outcome_unknown');
    });
    const after = await gateway.apply(SESSION, { action: 'dismiss', id: 'A1' });
    expect(after.sessionId).toBe(SESSION);
    expect(calls.map(call => call.route)).toEqual([
      'POST /v1/ferrets/:ferretId/agenda',
      'GET /v1/ferrets/:ferretId/agenda',
    ]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Nothing was sent twice');
    const replies = await gateway.sendReplies(SESSION);
    expect(replies.sessionId).toBe(SESSION);
  });

  test('a 200 "applied, answer not kept" returns the reconcile board, says nothing doubtful and sends no new id (X2)', async () => {
    const { gateway, calls, said } = scripted(() => ({
      replayed: true,
      answerKept: false,
      reconcile: 'GET /v1/ferrets/:ferretId/agenda',
      note: 'too big to keep',
    }));
    const after = await gateway.apply(SESSION, { action: 'dismiss', id: 'A1' });
    expect(after.sessionId).toBe(SESSION);
    expect(calls.map(call => call.route)).toEqual([
      'POST /v1/ferrets/:ferretId/agenda',
      'GET /v1/ferrets/:ferretId/agenda',
    ]);
    expect(said).toEqual([]);
  });

  test('a refusal that is not a receipt answer goes on as it came', async () => {
    const { gateway } = scripted(() => {
      throw Object.assign(new Error('ask changed'), { status: 409, code: 'ask_changed' });
    });
    await expect(gateway.apply(SESSION, { action: 'dismiss', id: 'A1' })).rejects.toThrow('ask changed');
  });
});
