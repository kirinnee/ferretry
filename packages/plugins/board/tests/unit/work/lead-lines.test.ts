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
const BY_OWNER = {
  ended: 'stopped',
  causes: { kind: 'read', causes: [{ at: NOW, act: 'stop', actor: { kind: 'owner' }, bootId: 'b1' }] },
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
    askFails: 0,
    tellFails: 0,
    holder: undefined as string | undefined | 'unknown',
    waits: false,
    answered: undefined as string | undefined,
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
      // As the kernel does it: a damaged file is never written over.
      if (!kept.ok) throw new Error('store_damaged');
      kept = { ok: true, value };
    },
  };
  const damage = (): void => {
    kept = { ok: false };
  };
  const warn = (message: string): void => void seen.warned.push(message);
  const held = new HeldLines(state as never, FILE, { warn });
  const lines = new LeadLines({
    serial: new KeyedSerial(),
    task: async () => set.task,
    waits: async () => set.waits,
    designAnswered: async () => set.answered,
    lead: async () => {
      if (set.lead === 'unread') throw new Error('Ferrets is off');
      return set.lead;
    },
    holder: async () => {
      if (set.holder === 'unknown') throw new Error('Ferrets is off');
      return set.holder;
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
    say: async (_task, line, { code }, kept) => {
      if (set.askFails > 0) {
        set.askFails -= 1;
        throw new Error('Asks is off');
      }
      seen.asked.push(kept ? code : `${code} not kept`);
      return `key-${String(line.version)}-${code}`;
    },
    over: async id => void seen.closed.push(id),
    warn,
  });
  const say = async (over: Partial<SaidLine> = {}) =>
    await lines.judge({
      task: { id: 'F2' as never, owner: 'lead-1' },
      version: 1,
      verb: 'approve',
      line: 'go on with it.',
      sendId: 'spec-answer-a1',
      nothingToDo: false,
      ...over,
    });
  return { set, seen, held, lines, say, damage };
};

describe('a line for a stopped ferret', () => {
  test('waits, is noted and asked about once, and goes out once when it runs again', async () => {
    const p = played();
    expect(await p.say()).toBeUndefined();
    expect(await p.say()).toBeUndefined();
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual([]);
    expect(p.seen.notes).toEqual(['go on with it. (it waits until its ferret runs again)']);
    expect(p.seen.asked).toEqual(['warden']);
    p.set.lead = 'running';
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.']);
    expect(p.seen.closed).toEqual(['F2']);
    expect(await p.held.lines()).toEqual([]);
  });

  test('a send that fails is tried again; a question that cannot be asked now is asked at the next look', async () => {
    const p = played();
    p.set.askFails = 2;
    expect(await p.say()).toBeUndefined();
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
    // Each reason is said once, however often it is tried.
    expect(p.seen.warned).toHaveLength(2);
  });

  test('whether it runs cannot be read: it waits in silence, and is judged as soon as it can be', async () => {
    const p = played();
    p.set.lead = 'unread';
    expect(await p.say()).toBeUndefined();
    await p.lines.look();
    expect([p.seen.told, p.seen.asked]).toEqual([[], []]);
    p.set.lead = { ended: 'completed', causes: { kind: 'absent' } };
    await p.lines.look();
    expect(p.seen.told).toHaveLength(1);
  });

  test('one the owner stopped is told at once by a yes and a change: nothing is kept, noted or asked', async () => {
    const p = played();
    p.set.lead = BY_OWNER;
    for (const verb of ['approve', 'change'] as const) expect(await p.say({ verb })).toBe('lead-1');
    expect(await p.held.lines()).toEqual([]);
    expect([p.seen.notes, p.seen.asked]).toEqual([[], []]);
  });

  test('an answer given while nobody can read whether it runs starts one the owner had stopped, once, and none the Warden stopped', async () => {
    for (const [lead, told, asked] of [
      [BY_OWNER, ['lead-1 spec-answer-a1: go on with it.'], []],
      [WARDEN, [], ['warden']],
    ] as const) {
      const p = played();
      p.set.lead = 'unread';
      expect(await p.say()).toBeUndefined();
      expect(p.seen.notes).toEqual(['go on with it. (its ferret cannot be read yet: it goes to it as soon as it can)']);
      p.set.lead = lead;
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect(p.seen.told).toEqual([...told]);
      expect(p.seen.asked).toEqual([...asked]);
    }
  });

  test('once the owner was asked about a stop, a stop of their own starts nobody either: that one is asked about', async () => {
    const p = played();
    await p.say();
    p.set.lead = BY_OWNER;
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual([]);
    expect(p.seen.asked).toEqual(['warden', 'your-stop']);
  });

  test('another live ferret has the task: that one gets every word, and no stopped lead is started, asked about or waited for', async () => {
    for (const lead of [BY_OWNER, WARDEN, { ended: 'completed', causes: { kind: 'absent' } } as never]) {
      const p = played();
      p.set.lead = lead;
      p.set.holder = 'mara';
      for (const verb of ['approve', 'change', 'park'] as const) expect(await p.say({ verb })).toBe('mara');
      expect([await p.held.lines(), p.seen.notes, p.seen.asked]).toEqual([[], [], []]);
      // It ends before the press: the lead's own rule again.
      p.set.holder = undefined;
      expect(await p.say()).toBe(lead === WARDEN ? undefined : 'lead-1');
    }
  });

  test('a lead that runs hears it itself, whoever else has the task', async () => {
    const p = played();
    p.set.lead = 'running';
    p.set.holder = 'mara';
    expect(await p.say()).toBe('lead-1');
  });

  test('words that wait go to whoever takes the task meanwhile, and their question is over', async () => {
    const p = played();
    await p.say();
    p.set.holder = 'mara';
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual(['mara spec-answer-a1: go on with it.']);
    expect(p.seen.closed).toEqual(['F2']);
  });

  test('a yes to a task that waits on another one starts its stopped ferret once, when it is free, with the words for then', async () => {
    const p = played();
    p.set.lead = BY_OWNER;
    p.set.waits = true;
    expect(await p.say({ line: 'it still waits for &F9.', onceFree: 'go on with it.' })).toBeUndefined();
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect([p.seen.told, p.seen.asked]).toEqual([[], []]);
    expect(p.seen.notes).toEqual(['it still waits for &F9. (its ferret goes on once the task is free)']);
    p.set.waits = false;
    for (let look = 0; look < 3; look += 1) await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.']);
  });

  test('the owner stopped it after that yes, while the task still waited: the yes starts nobody, and they are asked once', async () => {
    for (const [yesAt, told, asked] of [
      ['2026-10-30T10:00:00.000Z', [], ['your-stop']],
      ['2026-10-30T10:02:00.000Z', ['lead-1 spec-answer-a1: go on with it.'], []],
    ] as const) {
      const p = played();
      p.set.task = at(1, { spec: { version: 1, bytes: 1, approved: { via: 'owner', by: 'owner', at: yesAt } } });
      p.set.lead = BY_OWNER;
      p.set.waits = true;
      await p.say({ onceFree: 'go on with it.' });
      await p.lines.look();
      p.set.waits = false;
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect(p.seen.told).toEqual([...told]);
      expect(p.seen.asked).toEqual([...asked]);
    }
  });

  test('a terminal the owner closed before that yes is started by it, one closed after it is asked about', async () => {
    const approved = { via: 'owner', by: 'owner', at: '2026-10-30T10:00:00.000Z' };
    for (const [endedAt, told, asked] of [
      ['2026-10-30T09:59:00.000Z', ['lead-1 spec-answer-a1: go on with it.'], []],
      ['2026-10-30T10:02:00.000Z', [], ['closed']],
    ] as const) {
      const p = played();
      p.set.task = at(1, { spec: { version: 1, bytes: 1, approved } });
      p.set.lead = { ended: 'closed', causes: { kind: 'absent' }, endedAt };
      p.set.waits = true;
      await p.say({ onceFree: 'go on with it.' });
      p.set.waits = false;
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect(p.seen.told).toEqual([...told]);
      expect(p.seen.asked).toEqual([...asked]);
    }
  });

  test('a stop in the second between the answer and its line starts nobody: the words wait, and there is one question', async () => {
    for (const verb of ['approve', 'change'] as const) {
      const p = played();
      p.set.lead = BY_OWNER;
      const late = { verb, answeredAt: '2026-10-30T10:00:59.000Z' };
      expect(await p.say(late)).toBeUndefined();
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect([p.seen.told, p.seen.asked]).toEqual([[], ['your-stop']]);
      p.set.lead = 'running';
      await p.lines.look();
      expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.']);
      const before = played();
      before.set.lead = BY_OWNER;
      expect(await before.say({ verb, answeredAt: '2026-10-30T10:01:01.000Z' })).toBe('lead-1');
    }
  });

  test('one that runs is told at once that the task still waits', async () => {
    const p = played();
    p.set.lead = 'running';
    p.set.waits = true;
    expect(await p.say({ onceFree: 'go on with it.' })).toBe('lead-1');
  });

  test('nobody can tell who has the task: nobody is started, and it is looked at again', async () => {
    const p = played();
    p.set.lead = BY_OWNER;
    p.set.holder = 'unknown';
    expect(await p.say()).toBeUndefined();
    await p.lines.look();
    expect(p.seen.told).toEqual([]);
    p.set.holder = undefined;
    await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.']);
  });

  test('comments join a line that waits, once, and do not take its place; one too long to keep is said on the task', async () => {
    const p = played();
    await p.say();
    const comments = {
      verb: 'change',
      line: '1. &F2/rain: twice',
      sendId: 'design-comments-F2-1',
      joins: 'Comments: read them.',
    } as const;
    expect(await p.say(comments)).toBeUndefined();
    expect(await p.say({ ...comments, sendId: 'design-comments-F2-2' })).toBeUndefined();
    expect(await p.held.lines()).toMatchObject([
      { verb: 'approve', sendId: 'spec-answer-a1', line: 'go on with it.\nComments: read them.' },
    ]);
    await p.say({ ...comments, sendId: 'design-comments-F2-3', joins: 'x'.repeat(4_000) });
    expect(p.seen.notes.at(-1)).toContain('tell it yourself');
    p.set.lead = 'running';
    await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 spec-answer-a1: go on with it.\nComments: read them.']);
  });

  test('a newer answer takes its place and what stands on the task ends; one that is told leaves nothing behind', async () => {
    const p = played();
    await p.say();
    p.set.task = at(2);
    await p.say({ version: 2, verb: 'change', line: 'smaller.', sendId: 'spec-answer-a2' });
    expect((await p.held.lines()).map(each => each.sendId)).toEqual(['spec-answer-a2']);
    expect(p.seen.closed).toEqual(['F2']);
    p.set.lead = 'running';
    expect(await p.say({ version: 2, sendId: 'spec-answer-a3' })).toBe('lead-1');
    expect(await p.held.lines()).toEqual([]);
    expect(p.seen.closed).toEqual(['F2', 'F2']);
  });

  const PARK = { verb: 'park', line: 'do not go on.', sendId: 'spec-park-answer-a2' } as const;

  test('"not now" starts nobody and asks nothing: it takes the place of what waited, and is read when its ferret runs next', async () => {
    for (const lead of [WARDEN, BY_OWNER, { ended: 'completed', causes: { kind: 'absent' } } as never]) {
      const p = played();
      await p.say();
      p.set.lead = lead;
      p.set.task = at(1, { stage: 'spec' });
      expect(await p.say(PARK)).toBeUndefined();
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect(p.seen.told).toEqual([]);
      expect(p.seen.notes.at(-1)).toBe('do not go on. (kept: its ferret reads it when it runs next)');
      expect(p.seen.asked).toEqual(['warden']);
      expect(p.seen.closed).toEqual(['F2']);
      p.set.lead = 'running';
      for (let look = 0; look < 3; look += 1) await p.lines.look();
      expect(p.seen.told).toEqual(['lead-1 spec-park-answer-a2: do not go on.']);
    }
  });

  test('"not now" is forgotten once the task goes on, and is only a note where it leaves nothing to do or its ferret is gone', async () => {
    const p = played();
    p.set.task = at(1, { stage: 'parked' });
    await p.say(PARK);
    await p.lines.look();
    expect(await p.held.lines()).toHaveLength(1);
    p.set.task = at(1);
    p.set.lead = 'running';
    await p.lines.look();
    expect([p.seen.told, await p.held.lines()]).toEqual([[], []]);
    p.set.lead = WARDEN;
    await p.say({ ...PARK, nothingToDo: true });
    p.set.task = at(1, { stage: 'spec' });
    p.set.lead = { ended: 'gone', causes: { kind: 'absent' } };
    await p.say({ ...PARK, sendId: 'spec-park-answer-a3' });
    expect(await p.held.lines()).toEqual([]);
    expect(p.seen.notes.slice(1)).toEqual([
      'do not go on. (its ferret does not run, so it was not told)',
      'do not go on. (its ferret does not run, so it was not told)',
    ]);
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
      await p.lines.look();
      expect(p.seen.told).toEqual([]);
      expect(await p.held.lines()).toEqual([]);
      expect(p.seen.closed).toEqual(['F2']);
    }
  });

  test('what the owner says of a design reaches the ferret of a task that is done: it ended while the design waited', async () => {
    const p = played();
    await p.say({ sendId: 'design-answer-a1', verb: 'change' });
    const done = (endedAt: string) =>
      ({
        ...at(1, { stage: 'done' }),
        history: [
          {
            type: 'staged',
            from: 'work',
            to: 'done',
            reason: 'built',
            lane: 'done',
            at: endedAt,
            actor: { kind: 'human' },
          },
        ],
      }) as unknown as Task;
    p.set.answered = '2026-12-20T10:05:00.000Z';
    p.set.task = done('2026-12-20T10:00:00.000Z');
    p.set.lead = 'running';
    await p.lines.look();
    expect(p.seen.told).toEqual(['lead-1 design-answer-a1: go on with it.']);
    expect(await p.held.lines()).toEqual([]);
    // Said before the end, or nobody knows when: the end is the newer word, and nothing is asked about a stopped ferret.
    for (const answered of ['2026-12-20T09:59:00.000Z', undefined]) {
      const other = played();
      await other.say({ sendId: 'design-answer-a1', verb: 'change' });
      other.set.answered = answered;
      other.set.task = done('2026-12-20T10:00:00.000Z');
      other.set.lead = 'running';
      await other.lines.look();
      expect([other.seen.told, await other.held.lines()]).toEqual([[], []]);
    }
    // A comment asks for something whenever it is written.
    const comment = played();
    await comment.say({ sendId: 'design-comments-F2-1', verb: 'change' });
    comment.set.task = done('2026-12-20T10:00:00.000Z');
    comment.set.lead = 'running';
    await comment.lines.look();
    expect(comment.seen.told).toHaveLength(1);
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

test('the file of the kept lines is damaged: the answer is over, its note says that nothing was kept, and it is asked about', async () => {
  const p = played();
  p.damage();
  expect(await p.say()).toBeUndefined();
  expect(await p.say({ task: { id: 'F3' as never, owner: 'lead-1' }, sendId: 'spec-answer-a2' })).toBeUndefined();
  expect(p.seen.notes).toHaveLength(2);
  expect(p.seen.notes[0]).toContain('it could not be kept for its ferret: tell it yourself');
  expect(p.seen.asked).toEqual(['warden not kept', 'warden not kept']);
  p.set.lead = 'running';
  await p.lines.look();
  expect(p.seen.told).toEqual([]);
  expect(await p.say({ sendId: 'spec-answer-a3' })).toBe('lead-1');
});

test('the kept lines: one for each task, and a damaged file reads as none and says so', async () => {
  const p = played();
  await p.say();
  expect(await p.held.lines()).toHaveLength(1);
  p.damage();
  expect(await p.held.lines()).toEqual([]);
  expect(p.seen.warned).toHaveLength(1);
});
