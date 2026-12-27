import { describe, expect, test } from 'bun:test';
import {
  AGENDA_SWITCH,
  ModeSwitchError,
  ModeSwitchService,
  TOPICS_SWITCH,
  WORK_SWITCH,
} from '../../../contract/mode-switch.ts';
import { isCarriedNote, partOfNote } from '@ferretry/core-mailbox/contract';

const make = (lines = WORK_SWITCH, name = 'Work mode') => {
  let enabled = true;
  const told: string[] = [];
  const service = new ModeSwitchService(
    {
      facts: async ferret => (ferret === 'nobody' ? undefined : { enabled, running: true }),
      write: async (_ferret, next) => {
        enabled = next;
      },
      now: () => '2026-12-26T10:00:00.000Z',
      tell: async (_ferret, line) => {
        told.push(line);
        return true;
      },
    },
    lines,
    name,
  );
  return { service, told };
};

describe('ModeSwitchService', () => {
  test('off, on, off tells the part its own sentence each time and says so in words', async () => {
    const { service, told } = make();
    const first = await service.set('f1', false);
    await service.set('f1', true);
    await service.set('f1', false);
    expect(told).toEqual([WORK_SWITCH.off, WORK_SWITCH.on, WORK_SWITCH.off]);
    expect(first.note).toBe('Work mode is off, from your next message on.');
    expect(first.restartRequired).toBe(false);
  });

  test('a press that changes nothing tells nobody', async () => {
    const { service, told } = make();
    expect((await service.set('f1', true)).note).toBe('Work mode was already on.');
    expect(told).toEqual([]);
  });

  test('a ferret that does not exist is a refusal in the domain words', async () => {
    const { service } = make();
    await expect(service.get('nobody')).rejects.toBeInstanceOf(ModeSwitchError);
  });
});

describe('the three sentences', () => {
  test('each is a carried note and names its own part, so two parts never wipe out each other', () => {
    expect([AGENDA_SWITCH.off, WORK_SWITCH.off, TOPICS_SWITCH.off].map(partOfNote)).toEqual([
      'Agenda',
      'Work',
      'Topics',
    ]);
    for (const line of [
      ...Object.values(AGENDA_SWITCH),
      ...Object.values(WORK_SWITCH),
      ...Object.values(TOPICS_SWITCH),
    ])
      expect(isCarriedNote(line)).toBe(true);
  });

  test('the old Agenda "on" sentence is still taken off a stored message', () => {
    const old = 'Agenda is now ON for you. The agenda part of your instructions holds again, from this message on.';
    expect(isCarriedNote(old)).toBe(true);
    expect(partOfNote(old)).toBe('Agenda');
  });
});

describe('a damaged modes file with the real store', () => {
  test('reads as on by default and throws when asked to: a right then reads it as off', async () => {
    const { modeOnFor } = await import('../../../contract/mode-switch-wiring.ts');
    const { StateModeStore } = await import('../../../contract/mode-switch.ts');
    const damaged = { read: async () => ({ ok: false, error: { sentence: 'modes.json is damaged' } }) } as never;
    const store = new StateModeStore(damaged, {} as never);
    const ferrets = { get: async () => ({ id: 'f1' }) as never };
    expect(await modeOnFor(store, ferrets)('f1')).toBe(true);
    await expect(modeOnFor(store, ferrets, 'throw')('f1')).rejects.toThrow('damaged');
  });
});

describe('modeOnFor', () => {
  const ferrets = (parents: Record<string, string | undefined>) => ({
    get: async (id: string) => (id in parents ? ({ id, parent: parents[id] } as never) : undefined),
  });
  test('walks up to the ferret with no parent; a loop ends the walk and counts as on', async () => {
    const { modeOnFor } = await import('../../../contract/mode-switch-wiring.ts');
    const off = { recorded: async (id: string) => (id === 'lead' ? false : undefined) };
    expect(await modeOnFor(off, ferrets({ lead: undefined, h: 'lead', hh: 'h' }))('hh')).toBe(false);
    expect(await modeOnFor({ recorded: async () => undefined }, ferrets({ a: 'b', b: 'a' }))('a')).toBe(true);
  });
});

describe('Topics on is the owner’s alone', () => {
  const OWNERS = 'Topics holds back the right to merge, so only the owner turns it on: under Options, Topics.';
  const build = async () => {
    const { modeSwitchRoutes } = await import('../../../contract/mode-switch-wiring.ts');
    const written: boolean[] = [];
    const service = {
      get: async () => ({ enabled: true, restartRequired: false, note: 'x' }),
      set: async (_ferret: string, enabled: boolean) => {
        written.push(enabled);
        return { restartRequired: false, note: 'done' };
      },
    } as never;
    const routes = modeSwitchRoutes('topics', service, { mayTouch: () => true }, undefined, OWNERS);
    const patch = routes['PATCH /v1/ferrets/:ferretId/topics-mode'];
    const call = (enabled: boolean, ferret?: string) =>
      ({
        params: new Map([['ferretId', 'f2']]),
        request: new Request('http://x/', { method: 'PATCH', body: JSON.stringify({ enabled }) }),
        ...(ferret === undefined
          ? { credential: { tokenClass: 'admin' }, actor: 'admin-cli' }
          : { credential: { tokenClass: 'ferret', ferret } }),
      }) as never;
    const asAdmin = (actor: string) =>
      ({
        params: new Map([['ferretId', 'f2']]),
        request: new Request('http://x/', { method: 'PATCH', body: JSON.stringify({ enabled: true }) }),
        credential: { tokenClass: 'admin' },
        actor,
      }) as never;
    const asClass = (tokenClass: string, extra: object = {}) =>
      ({
        params: new Map([['ferretId', 'f2']]),
        request: new Request('http://x/', { method: 'PATCH', body: JSON.stringify({ enabled: true }) }),
        credential: { tokenClass, ...extra },
      }) as never;
    return { patch: patch as (call: never) => Promise<{ status: number }>, call, asClass, asAdmin, written };
  };

  test('a ferret turns it on: 403 and nothing written, also for its helper and when it is on already', async () => {
    const { patch, call, written } = await build();
    expect(await patch(call(true, 'f1')).catch((error: { status: number }) => error.status)).toBe(403);
    expect(await patch(call(true, 'lead')).catch((error: { status: number }) => error.status)).toBe(403);
    expect(written).toEqual([]);
  });

  test('the Warden, a connector and an agent with no usable id are refused ON too; a device is a person', async () => {
    const { patch, asClass, asAdmin, written } = await build();
    const status = async (call: never) =>
      await patch(call).then(
        r => r.status,
        (error: { status: number }) => error.status,
      );
    expect(await status(asClass('warden'))).toBe(403);
    expect(await status(asClass('connector', { grant: 'g' }))).toBe(403);
    expect(await status(asClass('ferret'))).toBe(403);
    // The machine's own access with a ferret behind it (an agent at this computer) is not a person either.
    expect(await status(asAdmin('ferret:f1'))).toBe(403);
    expect(await status(asAdmin('ferret:'))).toBe(403);
    expect(written).toEqual([]);
    expect(await status(asClass('device', { principal: { holder: 'phone' } }))).toBe(200);
    expect(written).toEqual([true]);
  });

  test('a ferret turns its own off: 200; the owner turns it on: 200', async () => {
    const { patch, call, written } = await build();
    expect((await patch(call(false, 'f1'))).status).toBe(200);
    expect((await patch(call(true))).status).toBe(200);
    expect(written).toEqual([false, true]);
  });
});
