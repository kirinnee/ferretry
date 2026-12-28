import { describe, expect, test } from 'bun:test';
import type { Task, TaskEvent, TaskId } from '../../../contract/index.ts';
import { FIRST_MESSAGE } from '../../../daemon/lib/board/held-ready.ts';
import {
  type Finish,
  finishOf,
  isMissed,
  LOOK_AGAIN_MS,
  type MakeUp,
  type MissedDonePorts,
  MissedDones,
  TRY_AGAIN_MS,
  windowFrom,
} from '../../../daemon/lib/board/missed-done.ts';
import { SLOT_WAIT_PREFIX, waitsForSlot } from '../../../daemon/lib/work/slot-wait.ts';
import { quickRecord } from '../../../daemon/lib/work/quick-path.ts';
import { askedNote } from '../../../daemon/lib/work/outgrown.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import { boardTask } from './support.ts';

/** Nova says done at 10:00; the Board never hears it. What makes it up, and everything that must leave the task alone. */
const FINISH = '2026-12-04T10:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const nova = { kind: 'ferret', name: 'nova', ferret: 'nova' } as const;
const owner = { kind: 'owner' } as const;
const daemon = { kind: 'daemon' } as const;

type Line = readonly [at: string, actor: TaskEvent['actor'], event: Record<string, unknown>];
/** A story from its lines, numbered as the Board does; a line `undefined` is one the read did not carry. */
const story = (...lines: readonly (Line | undefined)[]): TaskEvent[] =>
  lines.flatMap((line, index) =>
    line === undefined
      ? []
      : [{ seq: index + 1, at: `2026-12-04T${line[0]}:00.000Z`, actor: line[1], ...line[2] } as unknown as TaskEvent],
  );
const CREATED: Line = ['08:00', owner, { type: 'created', laneId: 'new' }];
const CLAIMED: Line = ['09:00', nova, { type: 'assigned', from: 'lead', to: 'nova' }];
const note = (at: string, actor: TaskEvent['actor'], text = 'a word'): Line => [at, actor, { type: 'note', text }];
const staged = (at: string, actor: TaskEvent['actor']): Line => [
  at,
  actor,
  { type: 'staged', from: 'work', to: 'built' },
];

const taskOf = (history: TaskEvent[], over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F1', owner: 'lead', assignee: 'nova', work: { kind: 'make', stage: 'work' }, history, ...over });
const missed = (history: TaskEvent[], over: Partial<Task> = {}, asked = {}): boolean =>
  isMissed(taskOf(history, over), { ferret: 'nova', at: FINISH, clockHolds: true, ...asked });

describe('whether the Board missed a done', () => {
  test('nothing stands in the story since the finish: it did', () => {
    expect(missed(story(CREATED, CLAIMED))).toBe(true);
    expect(missed(story(CREATED, CLAIMED, note('09:30', nova)))).toBe(true);
  });

  test('its ferret’s done stands there, with words or without: it did not', () => {
    expect(missed(story(CREATED, CLAIMED, note('10:00', nova, 'done: green')))).toBe(false);
    expect(missed(story(CREATED, CLAIMED, note('10:01', nova, 'signalled done')))).toBe(false);
  });

  test('the done of an EARLIER launch, another ferret’s done and an ordinary note are not this done', () => {
    const lead = { kind: 'ferret', name: 'lead', ferret: 'lead' } as const;
    expect(missed(story(CREATED, CLAIMED, note('09:10', nova, 'done: first half')))).toBe(true);
    expect(missed(story(CREATED, CLAIMED, note('10:05', lead, 'done: mine')))).toBe(true);
    expect(missed(story(CREATED, CLAIMED, note('10:05', nova, 'done it')))).toBe(true);
  });

  test('its ferret was asked whether the task is still tiny: told again, the done would count as its answer', () => {
    const asked = askedNote({ files: [{ path: 'a.ts', added: 90, removed: 0 }], lines: 90 } as never);
    expect(missed(story(CREATED, CLAIMED, note('10:00', daemon, asked)))).toBe(false);
    expect(missed(story(CREATED, CLAIMED, note('09:20', daemon, asked)))).toBe(true);
    expect(missed(story(CREATED, CLAIMED, note('10:00', daemon, asked)), {}, { judged: 2 })).toBe(true);
  });

  test('another ferret held it all the time, and this one only wrote on it: no', () => {
    const others: Line = ['09:00', owner, { type: 'assigned', from: 'lead', to: 'orla' }];
    expect(missed(story(CREATED, others, note('09:30', nova)), { assignee: 'orla' })).toBe(false);
    expect(missed(story(CREATED, CLAIMED, note('09:30', nova)))).toBe(true);
  });

  test('its done stands there as a note alone, for the task waited for a slot then and does still: it did', () => {
    const full = note('10:00', daemon, `${SLOT_WAIT_PREFIX}project is at capacity`);
    const done = note('10:01', nova, 'done: green');
    const quick = { kind: 'make', triage: quickRecord('make') } as const;
    const waits = { work: { ...quick, stage: 'stalled', resumeTo: 'work' } } as Partial<Task>;
    const noted = story(CREATED, CLAIMED, full, done);
    expect(missed(noted, waits)).toBe(true);
    expect(missed(noted, { work: { ...quick, stage: 'work' } } as Partial<Task>)).toBe(false);
    // Put there again after its done: that done was heard.
    expect(missed(story(CREATED, CLAIMED, full, done, note('10:02', daemon, `${SLOT_WAIT_PREFIX}full`)), waits)).toBe(
      false,
    );
    // The same words of a ferret are no wait of the planner.
    expect(missed(story(CREATED, CLAIMED, note('10:00', nova, `${SLOT_WAIT_PREFIX}full`), done), waits)).toBe(false);
    // It is kept already, it waits for the owner, or its yes: nothing a done alone ends.
    for (const work of [
      { doneSignalledAt: FINISH },
      { ownerHold: { by: 'rounds', ask: 'A1', since: FINISH, words: 'stuck' } },
      { resumeTo: 'spec' },
      { triage: { ...quick.triage, quick: undefined } },
      { kind: 'watch' },
    ])
      expect([work, missed(noted, { work: { ...waits.work, ...work } } as Partial<Task>)]).toEqual([work, false]);
    // Touched since.
    expect(missed(story(CREATED, CLAIMED, full, done, ['10:05', owner, { type: 'blocked' }]), waits)).toBe(false);
    expect(
      missed(
        story(CREATED, CLAIMED, full, done, ['10:05', owner, { type: 'assigned', from: 'nova', to: 'nova' }]),
        waits,
      ),
    ).toBe(false);
    expect(waitsForSlot({ ...taskOf(noted, waits), dropped: { at: FINISH, by: owner, reason: 'x' } } as Task)).toBe(
      false,
    );
  });

  test('a hole in the story since the finish may hide the done: no', () => {
    expect(missed(story(CREATED, CLAIMED, undefined, note('10:05', owner)))).toBe(false);
    expect(missed(story(undefined, CLAIMED, note('10:05', owner)))).toBe(true);
    expect(missed(story(undefined, ['10:01', nova, CLAIMED[2]]))).toBe(false);
    expect(missed(story(CREATED, undefined, note('09:50', nova), note('10:05', owner)))).toBe(true);
    // What an earlier look has read already may be missing in the read of the write.
    expect(missed(story(CREATED, CLAIMED, undefined, note('10:05', owner)), {}, { judged: 3 })).toBe(true);
  });

  test('given away or dropped since, whoever did it, the daemon too: no', () => {
    const given = { type: 'assigned', from: 'nova', to: 'orla' };
    for (const by of [owner, daemon]) {
      expect(missed(story(CREATED, CLAIMED, ['10:05', by, { type: 'dropped', reason: 'x' }]))).toBe(false);
      // Taken from it and given to nobody: it still stands with the ferret, for the task is its own.
      const taken = story(CREATED, CLAIMED, ['10:05', by, { type: 'assigned', from: 'nova', to: null }]);
      expect(missed(taken, { owner: 'nova', assignee: null })).toBe(false);
      expect(missed(story(CREATED, CLAIMED, ['10:05', by, given]), { assignee: 'orla' })).toBe(false);
      // Given back to it: a new round, which the old done does not end, whether the clock can be trusted or not.
      const back = story(CREATED, CLAIMED, ['10:05', by, given], ['10:06', by, { ...given, to: 'nova', from: 'orla' }]);
      expect(missed(back)).toBe(false);
      expect(missed(back, {}, { clockHolds: false })).toBe(false);
    }
  });

  test('moved by a person or a ferret since: no; by the daemon, for a pull request: yes', () => {
    expect(missed(story(CREATED, CLAIMED, staged('10:05', owner)))).toBe(false);
    expect(missed(story(CREATED, CLAIMED, staged('10:05', { kind: 'ferret', name: 'lead', ferret: 'lead' })))).toBe(
      false,
    );
    expect(missed(story(CREATED, CLAIMED, staged('10:05', daemon)))).toBe(true);
    for (const type of ['triaged', 'blocked', 'unblocked', 'spec-written', 'spec-approved', 'superseded'])
      expect(missed(story(CREATED, CLAIMED, ['10:05', owner, { type }]))).toBe(false);
    for (const type of ['linked', 'field-edited', 'ordered'])
      expect(missed(story(CREATED, CLAIMED, ['10:05', owner, { type }]))).toBe(true);
  });

  test('a move BEFORE the finish is no reason, but only where the clock can be trusted', () => {
    const before = story(CREATED, CLAIMED, staged('09:30', owner));
    expect(missed(before)).toBe(true);
    expect(missed(before, {}, { clockHolds: false })).toBe(false);
    expect(missed(story(CREATED, staged('08:30', owner), CLAIMED), {}, { clockHolds: false })).toBe(true);
  });

  test('a ferret that wrote nothing: the task it owns from the start, and none that nobody gave it', () => {
    expect(missed(story(CREATED), { owner: 'nova', assignee: null })).toBe(true);
    expect(missed(story(CREATED))).toBe(false);
  });

  test('a task held ready for work that never came is no task', () => {
    const held = {
      owner: 'nova',
      assignee: null,
      work: { kind: 'make', stage: 'triage' },
      ask: { text: 'Which day?', source: FIRST_MESSAGE },
      askedBy: 'person',
      visibilitySource: 'default',
    } as Partial<Task>;
    expect(missed(story(CREATED), { ...held, visibility: 'private' })).toBe(false);
    expect(missed(story(CREATED), { ...held, visibility: 'public' })).toBe(true);
  });
});

describe('when a ferret finished', () => {
  const ferret = { id: 'nova', state: 'stopped', stateAt: '2026-12-04T09:59:00.000Z' };
  test('by its own word, else by the cause of its end; never one that works or that somebody stopped', () => {
    expect(finishOf({ ...ferret, finishedAt: FINISH })).toEqual({ ferret: 'nova', at: FINISH });
    expect(finishOf({ ...ferret, cause: { kind: 'completed' } })).toEqual({ ferret: 'nova', at: ferret.stateAt });
    expect(finishOf({ ...ferret, cause: { kind: 'stopped' } })).toBeUndefined();
    expect(finishOf(ferret)).toBeUndefined();
    expect(finishOf({ ...ferret, state: 'working', finishedAt: FINISH })).toBeUndefined();
  });
});

describe('how far back a start looks', () => {
  const now = Date.parse('2026-12-07T08:00:00.000Z');
  test('24 hours before the daemon last ran; before now when nobody can say when that was', () => {
    expect(windowFrom(FINISH, now)).toBe(Date.parse(FINISH) - DAY);
    for (const sign of [null, 'yesterday', '2027-01-01T00:00:00.000Z']) expect(windowFrom(sign, now)).toBe(now - DAY);
  });
});

const world = (over: Partial<MissedDonePorts> = {}, tasks: Record<string, Task> = {}) => {
  const told: { ferret: string; words: string | undefined; how: MakeUp }[] = [];
  const log: string[] = [];
  const slept: number[] = [];
  const finishes = new Map<string, Finish>([['nova', { ferret: 'nova', at: FINISH }]]);
  const held: Record<string, Task> = { nova: taskOf(story(CREATED, CLAIMED)), ...tasks };
  const subject = new MissedDones({
    finished: async () => [...finishes.values()],
    finishOf: async ferret => finishes.get(ferret),
    words: async () => 'built',
    focused: async () => new Set(Object.keys(held)),
    focusOf: async ferret => (held[ferret] === undefined ? null : { id: ferret as TaskId }),
    task: async id => held[id],
    readOnly: async () => false,
    answered: async () => false,
    signalled: async (ferret, words, how) => {
      told.push({ ferret, words, how });
      return {};
    },
    lastRan: async () => FINISH,
    nowMs: () => Date.parse(FINISH) + 60_000,
    sleep: async ms => void slept.push(ms),
    line: new KeyedSerial(),
    info: message => void log.push(`info ${message}`),
    warn: message => void log.push(`warn ${message}`),
    ...over,
  });
  return { subject, told, log, slept, finishes, held };
};

describe('the look of a start', () => {
  test('makes a missed done up with the ferret’s words, wakes nobody, and looks once however often it is asked', async () => {
    const w = world();
    await Promise.all([w.subject.look(), w.subject.through(), w.subject.look()]);
    expect(w.told).toHaveLength(1);
    expect(w.told[0]).toMatchObject({ ferret: 'nova', words: 'built', how: { wakes: false } });
    expect(w.log).toEqual(['info the Board made up 1 done it had missed']);
  });

  test('the write asks again whether it is still missed, of the task as it is stored then', async () => {
    const w = world();
    await w.subject.look();
    const still = w.told[0]?.how.still;
    expect(still?.(taskOf(story(CREATED, CLAIMED)))).toBe(true);
    expect(still?.(taskOf(story(CREATED, CLAIMED, note('10:01', nova, 'done: built'))))).toBe(false);
    expect(still?.(taskOf(story(CREATED, CLAIMED, staged('10:01', owner))))).toBe(false);
  });

  test('a done that was only noted is told as long as the task waits: back at work, the note would be written twice', async () => {
    const work = { kind: 'make', triage: quickRecord('make') } as const;
    const noted = story(
      CREATED,
      CLAIMED,
      note('10:00', daemon, `${SLOT_WAIT_PREFIX}full`),
      note('10:01', nova, 'done: green'),
    );
    const waits = taskOf(noted, { work: { ...work, stage: 'stalled', resumeTo: 'work' } } as Partial<Task>);
    const w = world({}, { nova: waits });
    await w.subject.look();
    const still = w.told[0]?.how.still;
    expect(still?.(waits)).toBe(true);
    expect(still?.(taskOf(noted, { work: { ...work, stage: 'work' } } as Partial<Task>))).toBe(false);
  });

  test('it tells nobody of a done outside its window, of a ferret with no task here, or one that works again', async () => {
    const old = world({ lastRan: async () => '2026-12-05T10:00:00.001Z', nowMs: () => Date.parse(FINISH) + 9 * DAY });
    const homeless = world({ focused: async () => new Set() });
    const again = world({ finishOf: async () => undefined });
    const gone = world({ task: async () => undefined });
    const heard = world({}, { nova: taskOf(story(CREATED, CLAIMED, note('10:00', nova, 'done: built'))) });
    for (const w of [old, homeless, again, gone, heard]) {
      await w.subject.look();
      expect(w.told).toEqual([]);
      expect(w.log).toEqual([]);
    }
  });

  test('a done of this very run is heard live, never by the look as well', async () => {
    let now = Date.parse(FINISH) - 1;
    const w = world({ nowMs: () => now });
    now += 60_000;
    await w.subject.look();
    expect(w.told).toEqual([]);
    await w.subject.again('nova', 'the disk is full');
    expect(w.told).toHaveLength(1);
  });

  test('once the look is over nobody waits any more', async () => {
    const w = world();
    await w.subject.look();
    await w.subject.through();
    expect(w.slept).toEqual([]);
  });

  test('no note stands there on purpose: a plain answer and an archived board are left alone, quietly', async () => {
    for (const over of [{ answered: async () => true }, { readOnly: async () => true }]) {
      const w = world(over);
      await w.subject.look();
      expect(w.told).toEqual([]);
      expect(w.log).toEqual([]);
      expect(w.slept).toEqual([]);
    }
  });

  test('a conversation that cannot be read is no answer: it looks again later, and then judges', async () => {
    const answers: (boolean | 'unread')[] = ['unread', 'unread', false];
    const w = world({ answered: async () => answers.shift() ?? 'unread' });
    await w.subject.look();
    expect(w.told).toEqual([]);
    for (let tries = 0; tries < 100 && w.told.length === 0; tries += 1) await Bun.sleep(1);
    expect(w.told).toHaveLength(1);
    expect(w.slept).toEqual([...LOOK_AGAIN_MS.slice(0, 2)]);
  });

  test('and one that is never readable waits for the next start, with nothing told', async () => {
    const w = world({ answered: async () => 'unread' });
    await w.subject.look();
    for (let tries = 0; tries < 100 && w.slept.length < LOOK_AGAIN_MS.length; tries += 1) await Bun.sleep(1);
    await Bun.sleep(5);
    expect(w.slept).toEqual([...LOOK_AGAIN_MS]);
    expect(w.told).toEqual([]);
  });

  test('a write that fails is tried again; the ones that came through are not told twice', async () => {
    const calls: string[] = [];
    const w = world(
      {
        signalled: async ferret => {
          calls.push(ferret);
          return ferret === 'nova' && calls.length < 3 ? { unavailable: 'the disk is full' } : {};
        },
      },
      {
        orla: taskOf(story(CREATED, ['09:00', nova, { type: 'assigned', from: 'lead', to: 'orla' }]), {
          assignee: 'orla',
        }),
      },
    );
    w.finishes.set('orla', { ferret: 'orla', at: FINISH });
    await w.subject.look();
    expect(calls).toEqual(['nova', 'orla', 'nova']);
    expect(w.slept).toEqual([1_000]);
    expect(w.log).toEqual(['info the Board made up 2 dones it had missed']);
  });

  test('words that cannot be read are asked for again, and the next ferret does not wait for them', async () => {
    let calls = 0;
    const orla = taskOf(story(CREATED, ['09:00', nova, { type: 'assigned', from: 'lead', to: 'orla' }]), {
      assignee: 'orla',
    });
    const w = world(
      {
        words: async ferret => {
          calls += 1;
          if (calls === 1) throw new Error('the file is locked');
          return `${ferret} built it`;
        },
      },
      { orla },
    );
    w.finishes.set('orla', { ferret: 'orla', at: FINISH });
    await w.subject.look();
    expect(w.told.map(each => each.words)).toEqual(['orla built it', 'nova built it']);
    expect(w.slept).toEqual([1_000]);
  });

  test('a board that stays away is said once, by name and reason', async () => {
    const w = world({ signalled: async () => ({ unavailable: 'the disk is full' }) });
    await w.subject.look();
    expect(w.slept).toEqual([...TRY_AGAIN_MS]);
    expect(w.log).toEqual(['warn could not record the missed done of nova on its task: the disk is full']);
  });

  test('ferrets that cannot be read are asked for again, and what never comes is said', async () => {
    let calls = 0;
    const later = world({
      finished: async () => {
        calls += 1;
        if (calls === 1) throw new Error('not ready');
        return [{ ferret: 'nova', at: FINISH }];
      },
    });
    await later.subject.look();
    expect(later.told).toHaveLength(1);
    const never = world({ finished: async () => await Promise.reject(new Error('not ready')) });
    await never.subject.look();
    expect(never.log).toEqual(['warn the Board did not look for a done it missed: not ready']);
    const signless = world({ lastRan: async () => await Promise.reject(new Error('no file')) });
    await signless.subject.look();
    expect(signless.log).toEqual(['warn the Board did not look for a done it missed: no file']);
  });

  test('a look that hangs holds nobody longer than a minute', async () => {
    const w = world({ finished: () => new Promise(() => undefined) });
    await w.subject.through();
    expect(w.slept).toEqual([60_000]);
    expect(w.told).toEqual([]);
  });

  test('a Board that stops ends the tries', async () => {
    const w = world({
      signalled: async () => ({ unavailable: 'the disk is full' }),
      sleep: async () => await Promise.reject(new Error('stopped')),
    });
    await w.subject.look();
    await w.subject.again('nova', 'the disk is full');
    expect(w.log).toEqual([]);
  });
});

describe('a live done whose write failed', () => {
  test('is tried again after 1, 5 and 30 s, may wake its ferret as any live one, and then is said', async () => {
    const hows: boolean[] = [];
    const w = world({
      signalled: async (_ferret, _words, how) => {
        hows.push(how.wakes);
        return { unavailable: 'still full' };
      },
    });
    await w.subject.again('nova', 'the disk is full');
    expect(w.slept).toEqual([1_000, 5_000, 30_000]);
    expect(hows).toEqual([true, true, true]);
    expect(w.log).toEqual(["warn could not record nova's done on its task: still full"]);
  });

  test('ends at the first try that comes through or finds nothing to do', async () => {
    const w = world();
    await w.subject.again('nova', 'x');
    expect(w.slept).toEqual([1_000]);
    w.held.nova = taskOf(story(CREATED, CLAIMED, note('10:00', nova, 'done: built')));
    await w.subject.again('nova', 'x');
    expect(w.told).toHaveLength(1);
    expect(w.log).toEqual([]);
  });
});
