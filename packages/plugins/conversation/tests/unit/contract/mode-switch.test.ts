import { describe, expect, test } from 'bun:test';
import {
  AGENDA_SWITCH,
  ModeSwitchError,
  ModeSwitchService,
  TOPICS_SWITCH,
  WORK_SWITCH,
} from '../../../contract/mode-switch.ts';
import { AGENDA_NOTES, isCarriedNote, partOfNote, TOPICS_NOTES, WORK_NOTES } from '@ferretry/core-mailbox/contract';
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

  test('the old Agenda "on" sentence is still taken off a stored message', () => {
    const old = 'Agenda is now ON for you. The agenda part of your instructions holds again, from this message on.';
    expect(isCarriedNote(old)).toBe(true);
    expect(partOfNote(old)).toBe('Agenda');
  });

  test('every ON line names the command that gives the part a ferret started without it, and the old ON sentences of Work and Topics still come off', () => {
    for (const [notes, part] of [
      [AGENDA_NOTES, 'agenda'],
      [WORK_NOTES, 'work'],
      [TOPICS_NOTES, 'topics'],
    ] as const)
      expect(notes.on).toContain(`fy instructions --text ${part}`);
    for (const old of [
      'Work is now ON for you. The work part of your instructions holds again, from this message on.',
      'Topics are now ON for you. The topics part of your instructions holds again, from this message on.',
    ]) {
      expect(isCarriedNote(old)).toBe(true);
      expect(partOfNote(old)).toBe(old.startsWith('Work') ? 'Work' : 'Topics');
    }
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
