import { describe, expect, test } from 'bun:test';
import {
  AGENDA_SWITCH,
  plainReading,
  pressedLine,
  pressMode,
  ModeSwitchError,
  ModeSwitchService,
  TOPICS_SWITCH,
  WORK_SWITCH,
} from '../../../contract/mode-switch.ts';
import { DRAWING_NOTES, isCarriedNote, partOfNote } from '@ferretry/core-mailbox/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { deviceStanding, ferretStanding, ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';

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

  test('the line about old drawings is a note of its own part, so a switch never wipes it out', () => {
    expect(isCarriedNote(DRAWING_NOTES.old)).toBe(true);
    expect(partOfNote(DRAWING_NOTES.old)).toBe('Drawings');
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
    const call = (enabled: boolean, by: CallStanding) =>
      ({
        params: new Map([['ferretId', 'f2']]),
        request: new Request('http://x/', { method: 'PATCH', body: JSON.stringify({ enabled }) }),
        ...by,
      }) as never;
    return { patch: patch as (call: never) => Promise<{ status: number }>, call, written };
  };

  test('a ferret turns it on: 403 and nothing written, also for its helper and when it is on already', async () => {
    const { patch, call, written } = await build();
    expect(
      await patch(call(true, ferretStanding('f1' as FerretId))).catch((error: { status: number }) => error.status),
    ).toBe(403);
    expect(
      await patch(call(true, ferretStanding('lead' as FerretId))).catch((error: { status: number }) => error.status),
    ).toBe(403);
    expect(written).toEqual([]);
  });

  test('a ferret turns its own off: 200; the owner turns it on: 200', async () => {
    const { patch, call, written } = await build();
    expect((await patch(call(false, ferretStanding('f1' as FerretId)))).status).toBe(200);
    expect((await patch(call(true, ownerStanding()))).status).toBe(200);
    expect(written).toEqual([false, true]);
  });

  const connector = {
    actor: 'connector:abc',
    credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'abc' },
  } as CallStanding;
  test.each<[string, CallStanding]>([
    ['the Warden', wardenStanding('w1' as FerretId)],
    ['a connector', connector],
    ['the machine\u2019s own token with a ferret behind it', { ...ownerStanding(), actor: 'ferret:f1' }],
    ['the machine\u2019s own token with an agent that has no id', { ...ownerStanding(), actor: 'ferret:' as never }],
    [
      'a ferret\u2019s own token that names no ferret',
      { credential: { kind: 'authenticated', tokenClass: 'ferret' } } as never,
    ],
    ['a call nobody stands behind', {}],
  ])('%s turns it on: 403 and nothing written', async (_who, by) => {
    const { patch, call, written } = await build();
    expect(await patch(call(true, by)).catch((error: { status: number }) => error.status)).toBe(403);
    expect(written).toEqual([]);
  });

  test.each<[string, CallStanding]>([
    ['a paired device', deviceStanding('phone')],
    ['the owner at the computer, in the app', ownerStanding('ui')],
    ['the owner at the computer, by fy', ownerStanding('cli')],
  ])('%s turns it on: 200', async (_who, by) => {
    const { patch, call, written } = await build();
    expect((await patch(call(true, by))).status).toBe(200);
    expect(written).toEqual([true]);
  });
});

describe('one press of the switch in the app', () => {
  const on = { ferret: 'zoe-1', enabled: true, restartRequired: false, note: 'Work is on, from your next message on.' };
  const reading = (enabled: boolean) => ({
    enabled,
    restartRequired: false,
    note: `Work is ${enabled ? 'on' : 'off'}.`,
  });
  const failed = (status: number, says: string) => Object.assign(new Error(says), { status });
  /** Presses "on" at a machine that answers the press and the look after it so; counts the looks. */
  const press = async (write: () => unknown, read: () => unknown = () => reading(false)) => {
    let looks = 0;
    const pressed = await pressMode('Work', true, {
      write: async () => write(),
      read: async () => {
        looks += 1;
        return read();
      },
    });
    return { ...pressed, looks };
  };
  const thrown = (reason: unknown) => () => {
    throw reason;
  };

  test('a name that is said of several has its own verb, in every sentence', async () => {
    const many = async (write: () => unknown, read: () => unknown) =>
      (await pressMode('Passive lessons', true, { are: true, write: async () => write(), read: async () => read() }))
        .says;
    expect(await many(thrown(failed(403, 'no')), () => null)).toBe('Passive lessons were not switched: no');
    expect(
      await many(
        () => null,
        () => plainReading('Passive lessons', false, true),
      ),
    ).toBe('Passive lessons were not switched. Try again.');
    expect(
      await many(
        () => null,
        () => plainReading('Passive lessons', true, true),
      ),
    ).toBe('Passive lessons are on.');
    expect(
      await many(
        () => null,
        () => null,
      ),
    ).toBe('It is not sure whether Passive lessons were switched. Look again before you press it.');
    expect(plainReading('Pack mode', false).note).toBe('Pack mode is off.');
  });

  test('the line on the page goes on after the ferret’s name', () => {
    expect(pressedLine({ kind: 'switched', enabled: true, says: 'Work is on.' })).toEqual({
      kind: 'answer',
      says: ': Work is on.',
    });
    expect(pressedLine({ kind: 'refused', says: 'Work was not switched.' })).toEqual({
      kind: 'refused',
      says: '’s Work was not switched.',
    });
    expect(pressedLine({ kind: 'unsure', says: 'It is not sure.' })).toEqual({
      kind: 'refused',
      says: ': It is not sure.',
    });
  });

  test('an answer it can read is said in the daemon’s words, with no second look', async () => {
    expect(await press(() => on)).toEqual({ kind: 'switched', enabled: true, says: on.note, looks: 0 });
  });

  test('a refusal says why, and nothing is asked again: it changed nothing', async () => {
    expect(await press(thrown(failed(403, 'only a person may switch this')))).toEqual({
      kind: 'refused',
      says: 'Work was not switched: only a person may switch this',
      looks: 0,
    });
  });

  test.each([
    ['an answer it cannot read', () => ({ enabled: 'perhaps' })],
    ['an answer that never came', thrown(new Error('socket closed'))],
    ['a daemon that failed after it wrote', thrown(failed(500, 'the daemon failed'))],
    ['a call that got no answer (status 0)', thrown(failed(0, 'HTTP 0'))],
  ])('after %s it looks again, and a switch that IS on is said to be on', async (_name, write) => {
    expect(await press(write, () => reading(true))).toEqual({
      kind: 'switched',
      enabled: true,
      says: 'Work is on.',
      looks: 1,
    });
  });

  test('a switch that still stands as before was not switched; the daemon’s own reason is said when it gave one', async () => {
    expect(await press(() => ({ enabled: 'perhaps' }))).toMatchObject({
      kind: 'refused',
      enabled: false,
      says: 'Work was not switched. Try again.',
    });
    expect(await press(thrown(failed(503, 'the disk is full')))).toMatchObject({
      kind: 'refused',
      enabled: false,
      says: 'Work was not switched: the disk is full',
    });
  });

  test.each([
    ['fails', thrown(new Error('socket closed'))],
    ['cannot be read either', () => ({ mode: 7 })],
  ])('when the second look %s it says that it is not sure, and claims no state', async (_name, read) => {
    expect(await press(() => ({ enabled: 'perhaps' }), read)).toEqual({
      kind: 'unsure',
      says: 'It is not sure whether Work was switched. Look again before you press it.',
      looks: 1,
    });
  });
});
