/**
 * WHAT THE DAEMON HALF DOES WHEN A SEAM FAILS (G1): a nudge Conversation refuses, a board that cannot be read in the middle
 * of a turn check, an ask that cannot be shown for an answered wake-up, and the two mode-route refusals. Each is a warning
 * in words (or the status that names it), never a throw out of a hook.
 */
import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { AccessBuzzApi } from '../../../contract/others.ts';
import { AgendaPort } from '../../../contract/index.ts';
import agenda from '../../../daemon/index.ts';
import { as, gateLikeAdmission } from '../../support/gate.ts';
import { raiseAsk } from './support.ts';

const ANSWER_ID = `an_${'0'.repeat(24)}`;
const LATER = '2026-12-08T13:00:00.000Z';
const ASKING = [
  { kind: 'message', role: 'user', text: 'ship it' },
  { kind: 'message', role: 'assistant', text: 'Shipped.\n\n## Waiting on you\n- Approve the release\n' },
] as never;
const REFUSED = { ok: false, error: { code: 'send_refused', message: 'that ferret is stopped' } };

async function world(
  options: { conversation?: ReturnType<typeof fakeConversation>; clock?: ReturnType<typeof fixedClock> } = {},
) {
  const store = new StubAsksV2Store();
  const view = store.view('agenda');
  const overrides: { find?: AsksApiV2['find']; show?: AsksApiV2['show'] } = {};
  const asks: AsksApiV2 = new Proxy(view, {
    get: (target, property) => {
      if (property === 'find' && overrides.find !== undefined) return overrides.find;
      if (property === 'show' && overrides.show !== undefined) return overrides.show;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), name: 'builder' });
  const buzzed: Array<Parameters<AccessBuzzApi['buzz']>[0]> = [];
  const cleared: Array<readonly string[]> = [];
  const access: AccessBuzzApi = {
    buzz: async message => {
      buzzed.push(message);
      return 1;
    },
    clear: async tags => {
      cleared.push(tags);
      return 1;
    },
  };
  const built: { half?: ReturnType<NonNullable<typeof agenda.build>> } = {};
  const implementation = {
    ...agenda,
    build: (ctx: Parameters<NonNullable<typeof agenda.build>>[0]) => {
      built.half = agenda.build?.(ctx);
      return built.half as NonNullable<typeof built.half>;
    },
  } as typeof agenda;
  const host = await testHost({
    plugins: [implementation],
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    gate: gateLikeAdmission(),
    fakes: { asks, ferrets },
    uses: { access, ...(options.conversation === undefined ? {} : { conversation: options.conversation }) },
  });
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const warnings = () => host.logs.filter(entry => entry.level === 'warn').map(entry => entry.message);
  return { host, store, ferrets, overrides, built, buzzed, cleared, flush, warnings };
}

const ended = (ferret: string) => ({
  ferret: ferretId(ferret),
  turn: 't1',
  outcome: 'completed' as const,
  endedAt: '2026-11-15T00:00:00.000Z' as never,
});

describe('the turn-end check', () => {
  test('a nudge Conversation refuses leaves no mark behind, so the next turn may try again', async () => {
    const conversation = fakeConversation();
    conversation.setEvents(ferretId('f1'), ASKING);
    let sent = 0;
    const refusing = {
      ...conversation,
      send: async () => {
        sent += 1;
        return REFUSED;
      },
    } as unknown as typeof conversation;
    const { host, built, flush, warnings } = await world({ conversation: refusing });
    for (const turn of ['t1', 't2']) {
      built.half?.hooks?.['turn.ended']?.({ ...ended('f1'), turn } as never);
      await flush();
      await host.clock.advance(2000);
      await flush();
    }
    expect(sent).toBe(2);
    expect(host.state('agenda').files.get('nudges.json') ?? '').not.toContain('attention-nudge');
    expect(warnings().filter(line => line.startsWith('agenda could not check the end of a turn of f1:'))).toHaveLength(
      2,
    );
  });

  test('a check that cannot read the transcript is a warning in words', async () => {
    const conversation = fakeConversation();
    const broken = {
      ...conversation,
      transcriptEvents: async () => {
        throw new Error('the transcript is damaged');
      },
    } as unknown as typeof conversation;
    const { host, built, flush, warnings } = await world({ conversation: broken });
    built.half?.hooks?.['turn.ended']?.(ended('f1') as never);
    await flush();
    await host.clock.advance(2000);
    await flush();
    expect(warnings().some(line => line.startsWith('agenda could not check the end of a turn of f1:'))).toBe(true);
  });
});

describe('the rest nudge', () => {
  test('a nudge Conversation refuses is a warning naming the ferret, and the sweep goes on', async () => {
    const conversation = fakeConversation();
    const refusing = { ...conversation, send: async () => REFUSED } as unknown as typeof conversation;
    const { host, store, warnings } = await world({ conversation: refusing, clock: fixedClock(LATER) });
    const ref = await raiseAsk(store, 'f1', 'e1');
    await store.view('agenda').answer(ref, { effect: 'needs-info' }, { requestId: 'owner:rest' as never, by: 'host' });
    host.state('agenda').files.set(
      'rest-nudges.json',
      JSON.stringify({
        format: 1,
        ferrets: {
          f1: {
            [ref]: { since: '2026-12-08T12:00:00.000Z', nudges: 0, at: '2026-12-08T12:00:00.000Z', sendId: 'seen' },
          },
        },
      }),
    );
    await host.runJob('rest-nudge');
    expect(warnings().some(line => line.startsWith('agenda could not nudge f1 about a resting item:'))).toBe(true);
  });
});

describe('asks.v2.answered', () => {
  test('an ask that cannot be shown marks nothing and throws nothing', async () => {
    const { host, store, overrides, flush, warnings } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    overrides.show = async () => {
      throw new Error('the board is damaged');
    };
    host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'agenda' });
    await flush();
    expect(host.state('agenda').files.get('seen.json')).toBeUndefined();
    expect(warnings().filter(line => line.includes('seen mark'))).toEqual([]);
  });
});

describe('the agenda mode routes', () => {
  test('refuse a ferret id in the path that is not usable', async () => {
    const { host } = await world();
    for (const id of ['%2E%2E', '%E0%A4%A']) {
      const response = await host.request('GET', `/v1/ferrets/${id}/agenda-mode`, as({ kind: 'owner' }));
      expect(response.status).toBe(400);
      expect(response.json<{ code: string }>().code).toBe('invalid_ferret_id');
    }
  });

  test('a failure that is not about the ferret is not told as “no such ferret”', async () => {
    const { host, ferrets } = await world();
    ferrets.get = async () => {
      throw new Error('the roster is damaged');
    };
    const response = await host.request('GET', '/v1/ferrets/f1/agenda-mode', as({ kind: 'owner' }));
    expect(response.status).toBe(500);
  });
});

describe('POST /v1/push/seen', () => {
  const body = { sessionId: 'f1', agendaId: 'A1' };

  test('keeps the ferret’s stop line while another ask on its board still waits, and takes it down when none does', async () => {
    const { host, store, built, buzzed, cleared, flush } = await world();
    const first = await raiseAsk(store, 'f1', 'e1', { kind: 'yesno', title: 'First' });
    await raiseAsk(store, 'f1', 'e2', { kind: 'yesno', title: 'Second' });
    built.half?.hooks?.['ferret.changed']?.({
      ferret: ferretId('f1'),
      state: 'idle',
      previous: 'busy',
      change: 'state',
    } as never);
    await flush();
    expect(buzzed).toHaveLength(1);

    const still = await host.request('POST', '/v1/push/seen', {
      body: { sessionId: 'f1', agendaId: first },
      ...as({ kind: 'owner' }),
    });
    expect(still.status).toBe(200);
    expect(still.json<{ tags: string[] }>().tags).toEqual([]);

    const second = (await store.view('agenda').find({ in: 'ferret:f1', state: ['open'] })).rows.find(
      row => row.id !== first,
    );
    // The owner replied to the first: it rests on its ferret now, so it no longer waits on the owner.
    await store.view('agenda').answer(first, { effect: 'needs-info' }, { requestId: 'owner:d1' as never, by: 'host' });
    const alone = await host.request('POST', '/v1/push/seen', {
      body: { sessionId: 'f1', agendaId: second?.id },
      ...as({ kind: 'owner' }),
    });
    expect(alone.json<{ tags: string[] }>().tags).toHaveLength(1);
    expect(cleared.at(-1)?.[0]).toContain('f1');
    expect(body.sessionId).toBe('f1');
  });
});

describe('the port Agenda provides', () => {
  test('reads the roll-up and the machine’s own agenda from the asks it is over', async () => {
    const { host, store } = await world();
    await raiseAsk(store, 'f1', 'e1');
    await store
      .view('daemon')
      .raise(
        { kind: 'notice', title: 'Disk is low', why: 'Free some', raisedBy: 'daemon' },
        { requestId: 'port:1' as never, raiseKey: 'test:port:1' },
      );
    const api = host.provided(AgendaPort);
    const page = await api.open({});
    expect(page.sessions.map(group => group.sessionId)).toContain('f1');
    const machine = await api.daemonAgenda();
    expect(machine.items).toHaveLength(1);
    expect(JSON.stringify(machine.items[0])).toContain('Disk is low');
  });
});
