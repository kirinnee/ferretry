import { describe, expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import type { LineFerret } from '../../daemon/lib/start-line-facts.ts';
import { START_LINE_REF, START_LINE_STILL_MS, StartLineNotice } from '../../daemon/lib/start-line-notice.ts';

const room: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const full: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
const LOOK = 30_000;
const LOOKS = START_LINE_STILL_MS / LOOK;
const waits = (id: string, parent?: string): LineFerret => ({
  id,
  state: 'starting',
  parent,
  waiting: { condition: 'waits for memory, 1 ahead of it, starts by itself' },
});
const lead: LineFerret = { id: 'lead', state: 'idle' };

function rig() {
  const did: string[] = [];
  let now = 1_000_000;
  let on = true;
  let refuses = false;
  const boot = () =>
    new StartLineNotice({
      notices: {
        raiseOrUpdate: async ref => {
          if (refuses) throw new Error('not now');
          did.push(`raise ${ref}`);
        },
        resolve: async ref => void did.push(`resolve ${ref}`),
      },
      armed: async () => on,
      nowMs: () => now,
    });
  let notice = boot();
  return {
    did,
    restart: () => {
      notice = boot();
    },
    sleep: (ms: number) => {
      now += ms;
    },
    turn: (next: boolean) => {
      on = next;
    },
    refuse: (next: boolean) => {
      refuses = next;
    },
    looks: async (count: number, ferrets: readonly LineFerret[] | undefined, hold: MachineHold | undefined = room) => {
      for (let each = 0; each < count; each += 1) {
        await notice.sync(hold, ferrets);
        now += LOOK;
      }
    },
  };
}

const RAISED = `raise ${START_LINE_REF}`;
const RESOLVED = `resolve ${START_LINE_REF}`;

describe('there is room, but nobody of the line starts', () => {
  test('is one notice after ten minutes, not before, and it goes away once one starts', async () => {
    const world = rig();
    await world.looks(LOOKS, [lead, waits('a', 'lead'), waits('b')]);
    expect(world.did).toEqual([]);
    await world.looks(3 * LOOKS, [lead, waits('a', 'lead'), waits('b')]);
    expect(world.did).toEqual([RAISED]);
    await world.looks(1, [lead, { id: 'a', state: 'working', parent: 'lead' }, waits('b')]);
    expect(world.did).toEqual([RAISED, RESOLVED]);
  });

  test('a line that moves is never named, however long somebody waits in it', async () => {
    const world = rig();
    await world.looks(1, []);
    world.did.length = 0;
    for (let turn = 0; turn < 6; turn += 1)
      await world.looks(LOOKS - 2, [waits(`n${String(turn)}`), waits(`n${String(turn + 1)}`), waits('last')]);
    expect(world.did).toEqual([]);
  });

  test('time in which the computer was full, slept, or could not be read does not count', async () => {
    const world = rig();
    const line = [waits('a')];
    await world.looks(LOOKS - 1, line);
    await world.looks(1, line, full);
    await world.looks(LOOKS - 1, line);
    world.sleep(8 * 60 * 60_000);
    await world.looks(LOOKS - 1, line);
    await world.looks(1, undefined);
    await world.looks(LOOKS, line);
    expect(world.did).toEqual([]);
    await world.looks(1, line);
    expect(world.did).toEqual([RAISED]);
  });

  test('one whose lead is down waits for its lead, not for the line', async () => {
    const world = rig();
    await world.looks(3 * LOOKS, [{ id: 'lead', state: 'stopped' }, waits('a', 'lead'), waits('b', 'gone')]);
    expect(world.did).not.toContain(RAISED);
  });

  test('a notice from before a restart, or while the computer is full again, is left as it is until the line moves', async () => {
    const world = rig();
    const line = [waits('a')];
    await world.looks(LOOKS + 1, line);
    await world.looks(5, line, full);
    world.restart();
    await world.looks(LOOKS - 1, line);
    expect(world.did).toEqual([RAISED]);
    await world.looks(1, []);
    expect(world.did).toEqual([RAISED, RESOLVED]);
  });

  test('says nothing while the Warden is off, and tries again when the notice was refused', async () => {
    const world = rig();
    const line = [waits('a')];
    world.turn(false);
    await world.looks(LOOKS + 2, line);
    expect(world.did).toEqual([]);
    world.turn(true);
    world.refuse(true);
    await expect(world.looks(1, line)).rejects.toThrow('not now');
    world.refuse(false);
    await world.looks(3, line);
    expect(world.did).toEqual([RAISED]);
  });
});
