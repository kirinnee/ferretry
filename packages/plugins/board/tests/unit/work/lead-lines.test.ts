import { describe, expect, test } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import type { HeldLinesFile, Task } from '../../../contract/index.ts';
import { HeldLines } from '../../../daemon/adapters/store/held-lines.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import { LeadLines, type SaidLine } from '../../../daemon/lib/work/lead-lines.ts';
import type { LineFacts } from '../../../daemon/lib/work/line-rule.ts';
import { workTask } from '../../support/work.ts';

const NOW = '2026-10-30T10:01:00.000Z';
const FILE = {} as StateFileDef<string, HeldLinesFile>;
const WARDEN = {
  ended: 'stopped',
  causes: { kind: 'read', causes: [{ at: NOW, act: 'stop', actor: { kind: 'warden' }, bootId: 'b1' }] },
} as never;
const task = {
  ...workTask({ kind: 'make', stage: 'work' }, { owner: 'lead-1' }),
  id: 'F2',
} as Task;
const at = (version: number, over: object = {}): Task =>
  ({ ...task, work: { ...task.work, spec: { version, bytes: 1 }, ...over } }) as unknown as Task;

const played = () => {
  const set = {
    lead: WARDEN as LineFacts['lead'],
    task: at(1) as Task | undefined,
    now: NOW,
    askFails: 0,
    tellFails: 0,
  };
  const seen = {
    told: [] as string[],
    notes: [] as string[],
    asked: [] as string[],
    closed: [] as string[],
    warned: [] as string[],
  };
  let kept: { ok: boolean; value?: HeldLinesFile } = { ok: true };
  const state = {
    read: async () => kept,
    write: async (_file: unknown, value: HeldLinesFile) => {
      kept = { ok: true, value };
    },
  };
  const damage = (): void => {
    kept = { ok: false };
  };
  const warn = (message: string): void => void seen.warned.push(message);
  const held = new HeldLines(state as never, FILE, { warn });
  const lines = new LeadLines({
    now: () => set.now as never,
    serial: new KeyedSerial(),
    task: async () => set.task,
    lead: async () => {
      if (set.lead === 'unread') throw new Error('Ferrets is off');
      return set.lead;
    },
    held,
    tell: async (ferret, line, sendId) => {
      if (set.tellFails > 0) {
        set.tellFails -= 1;
        throw new Error('the outbox is not taking writes');
      }
      seen.told.push(`${ferret} ${sendId}: ${line}`);
    },
    note: async (_task, text) => void seen.notes.push(text),
    ask: async (_task, line, { code }) => {
      if (set.askFails > 0) {
        set.askFails -= 1;
        throw new Error('Asks is off');
      }
      seen.asked.push(code);
      return `key-${String(line.version)}-${code}`;
    },
    close: async key => void seen.closed.push(key),
    warn,
  });
  const say = async (over: Partial<SaidLine> = {}) =>
    await lines.judge({
      task: { id: 'F2' as never, owner: 'lead-1' },
      version: 1,
      verb: 'approve',
      line: 'go on with it.',
      sendId: 'spec-answer-a1',
      wakes: true,
      goesOn: 'lead',
      ...over,
    });
  return { set, seen, held, lines, say, damage };
};

describe('a line for a stopped ferret', () => {
  test('waits, is noted and asked about once, and goes out once when it runs again', async () => {
    const p = played();
    expect(await p.say()).toBe('done');
    expect(await p.say()).toBe('done');
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual([]);
    expect(p.seen.notes).toEqual(['go on with it. (it waits until its ferret runs again)']);
    expect(p.seen.asked).toEqual(['warden']);
    p.set.lead = 'running';
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.']);
    expect(p.seen.closed).toEqual(['key-1-warden']);
    expect(await p.held.lines()).toEqual([]);
  });

  test('a send that fails is tried again; a question that cannot be asked now is asked at the next look', async () => {
    const p = played();
    p.set.askFails = 2;
    expect(await p.say()).toBe('done');
    await p.lines.look();
    expect(p.seen.asked).toEqual([]);
    await p.lines.look();
    expect(p.seen.asked).toEqual(['warden']);
    p.set.lead = 'running';
    p.set.tellFails = 1;
    await p.lines.look();
    expect(p.seen.told).toEqual([]);
    await p.lines.look();
    expect(p.seen.told).toHaveLength(1);
    expect(p.seen.warned).toHaveLength(3);
  });

  test('whether it runs cannot be read: it waits in silence, and is judged as soon as it can be', async () => {
    const p = played();
    p.set.lead = 'unread';
    expect(await p.say()).toBe('done');
    await p.lines.look();
    expect([p.seen.told, p.seen.asked]).toEqual([[], []]);
    p.set.lead = { ended: 'completed', causes: { kind: 'absent' } };
    await p.lines.look();
    expect(p.seen.told).toHaveLength(1);
  });

  test('a newer answer takes its place and closes its question; one that is told leaves nothing behind', async () => {
    const p = played();
    await p.say();
    p.set.task = at(2);
    await p.say({ version: 2, verb: 'change', line: 'smaller.', sendId: 'spec-answer-a2' });
    expect((await p.held.lines()).map(each => each.sendId)).toEqual(['spec-answer-a2']);
    expect(p.seen.closed).toEqual(['key-1-warden']);
    p.set.lead = 'running';
    expect(await p.say({ version: 2, sendId: 'spec-answer-a3' })).toBe('tell');
    expect(await p.held.lines()).toEqual([]);
    expect(p.seen.closed).toEqual(['key-1-warden', 'key-2-warden']);
  });

  test('parked: noted, and what waited before it is forgotten', async () => {
    const p = played();
    await p.say();
    expect(await p.say({ verb: 'park', line: 'do not go on.', sendId: 'spec-answer-a2' })).toBe('done');
    expect(await p.held.lines()).toEqual([]);
    expect(p.seen.notes).toHaveLength(2);
    expect(p.seen.asked).toEqual(['warden']);
  });

  test('a task that is gone, dropped, done, parked or at a newer plan: the words are dropped, not told', async () => {
    const over = [
      undefined,
      { ...at(1), dropped: { at: NOW } } as unknown as Task,
      at(1, { stage: 'done' }),
      at(1, { stage: 'parked' }),
      at(2),
    ];
    for (const now of over) {
      const p = played();
      await p.say();
      p.set.task = now;
      p.set.lead = 'running';
      expect(await p.lines.say('F2' as never, 1, 'start', NOW as never, 'a9')).toBe('over');
      await p.lines.look();
      expect(p.seen.told).toEqual([]);
      expect(await p.held.lines()).toEqual([]);
      expect(p.seen.closed).toEqual(['key-1-warden']);
    }
  });

  test('taken over by another ferret meanwhile: that one is told', async () => {
    const p = played();
    await p.say();
    p.set.task = { ...at(1), owner: 'lead-2' } as Task;
    p.set.lead = 'running';
    await p.lines.look();
    expect(p.seen.told).toEqual(['lead-2 spec-answer-a1: go on with it.']);
  });
});

describe('the owner’s press on Start', () => {
  test('sends the line at once; ten minutes later without it the owner is asked again, once', async () => {
    const p = played();
    await p.say();
    expect(await p.lines.say('F2' as never, 1, 'start', NOW as never, 'a9')).toBe('applied');
    expect(p.seen.told).toEqual(['lead-1 spec-start-a9: go on with it.']);
    p.set.now = '2026-10-30T10:10:59.000Z';
    await p.lines.look();
    expect(p.seen.asked).toEqual(['warden']);
    p.set.now = '2026-10-30T10:11:00.000Z';
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.asked).toEqual(['warden', 'not-up']);
    p.set.lead = 'running';
    await p.lines.look();
    // the press sent it already
    expect(p.seen.told).toHaveLength(1);
    expect(p.seen.closed).toEqual(['key-1-warden', 'key-1-not-up']);
  });

  test('a press that could not be sent is not kept as pressed', async () => {
    const p = played();
    await p.say();
    p.set.tellFails = 1;
    expect(p.lines.say('F2' as never, 1, 'start', NOW as never, 'a9')).rejects.toThrow('outbox');
    expect((await p.held.lines())[0]?.pressed).toBeUndefined();
  });

  test('left alone: nobody is asked again, also after another stop, and Start may still come later', async () => {
    const p = played();
    await p.say();
    expect(await p.lines.say('F2' as never, 1, 'leave', NOW as never, 'a9')).toBe('applied');
    p.set.lead = { ended: 'stopped', causes: { kind: 'unavailable' } };
    await p.lines.look();
    expect(p.seen.asked).toEqual(['warden']);
    p.set.lead = 'running';
    await p.lines.look();
    expect(p.seen.told).toHaveLength(1);
  });
});

test('the kept lines: one for each task, and a damaged file reads as none and says so', async () => {
  const p = played();
  await p.say();
  expect(await p.held.devicesKnown()).toBe(false);
  await p.held.knowDevices(true);
  expect(await p.held.devicesKnown()).toBe(true);
  expect(await p.held.lines()).toHaveLength(1);
  await p.held.knowDevices(false);
  expect(await p.held.devicesKnown()).toBe(false);
  p.damage();
  expect(await p.held.lines()).toEqual([]);
  expect(p.seen.warned).toHaveLength(1);
});
