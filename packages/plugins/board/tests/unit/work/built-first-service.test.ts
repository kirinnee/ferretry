import { describe, expect, test } from 'bun:test';
import type { Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/transcript-events.ts';
import { type BuiltFirst, toldNote } from '../../../daemon/lib/work/built-first.ts';
import {
  BuiltFirstService,
  type BuiltFirstPorts,
  builtFirstEntry,
  stillEntry,
  type TurnFerret,
} from '../../../daemon/lib/work/built-first-service.ts';
import type { HisPress } from '../../../daemon/lib/work/his-press.ts';
import { LEAVE_OPEN, REVIEW_IT, type ItemState } from '../../../daemon/lib/work/no-review-service.ts';
import type { RoundsHere } from '../../../daemon/lib/work/no-rounds.ts';
import type { ReviewStanding } from '../../../daemon/lib/work/review-gate.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/** The service alone: every port is made up. The whole way through the daemon is `integration/daemon/built-first.test.ts`. */
const LEAD: TurnFerret = { name: 'nova', folder: '/work/badge', runtime: 'haiku-one', helper: false };
const ID = 'F1' as TaskId;
const START = '2026-12-24T10:00:00.000Z';
const NO_CHANGE: RoundsHere = {
  kind: 'none',
  why: 'no-git',
  change: { kind: 'read', commits: [], files: [], uncommitted: [], others: [] },
};

const person = (text: string, timestamp: string | undefined = START): TranscriptEvent =>
  ({ kind: 'message', role: 'user', text, timestamp }) as TranscriptEvent;
const edit = (path: string, timestamp?: string): TranscriptEvent =>
  ({
    kind: 'tool-call',
    role: 'assistant',
    timestamp,
    call: { id: 'c1', name: 'Edit', input: { file_path: path } },
  }) as TranscriptEvent;
const shell = (command: string): TranscriptEvent =>
  ({ kind: 'tool-call', role: 'assistant', call: { id: 'c2', name: 'Bash', input: { command } } }) as TranscriptEvent;

const told = (kind: BuiltFirst, times: number, at = '2026-12-24T09:00:00.000Z'): Task['history'] =>
  Array.from({ length: times }, (_, index) => ({
    seq: index + 1,
    at,
    actor: { kind: 'daemon' },
    type: 'note',
    text: toldNote(kind, index + 1),
  })) as unknown as Task['history'];

const PRESS: HisPress = {
  item: 'A9',
  topic: 'A8',
  names: [],
  raisedAt: START,
  words: 'Build it',
  at: START,
  shown: 'The time stands first on small cards. Large cards stay as they are.',
  option: 'The time stands first on small cards.',
  unchanged: true,
};

const PLANNED: Partial<WorkBlock> = { stage: 'work', triage: triage(), spec: APPROVED_SPEC };

const world = (work: Partial<WorkBlock> = { stage: 'triage' }, over: Partial<Task> = {}) => {
  const now = {
    who: LEAD as TurnFerret | undefined,
    task: workTask(work, { id: ID, owner: 'f1', assignee: 'f1', ...over }) as Task | undefined,
    boardOn: true,
    stoppedAt: undefined as number | undefined,
    bounce: false,
    casesFail: false,
    asked: false,
    clock: Date.parse('2026-12-24T12:00:00.000Z'),
    cases: [] as readonly Task[],
    skipped: false,
    tail: [person('show the time first'), edit('src/card.ts')] as readonly TranscriptEvent[],
    pointsAt: false,
    changed: [] as readonly string[],
    standing: { kind: 'none' } as ReviewStanding,
    rounds: { kind: 'possible' } as RoundsHere,
    started: false as boolean | undefined,
    item: 'none' as ItemState,
    open: [] as string[],
    his: [] as readonly string[],
    press: undefined as HisPress | undefined,
    pressFails: false,
    fails: false,
  };
  const heard = { notes: [] as string[], told: [] as string[], raised: [] as string[], closed: [] as string[] };
  const warned: string[] = [];
  const keys: string[] = [];
  const starts: boolean[] = [];
  const ports: BuiltFirstPorts = {
    ferret: async () => now.who,
    boardOn: async () => now.boardOn,
    stoppedSince: async () => now.stoppedAt,
    asked: async () => now.asked,
    nowMs: () => now.clock,
    cases: async () => {
      if (now.casesFail) throw new Error('the board cannot be read');
      return now.task === undefined ? [] : now.cases.length > 0 ? now.cases : [now.task];
    },
    skipped: async () => now.skipped,
    tail: async () => now.tail,
    pointsAt: async () => now.pointsAt,
    leads: async () => now.task,
    get: async () => now.task,
    changedSince: async () => now.changed,
    standing: async () => now.standing,
    rounds: async () => now.rounds,
    started: async () => now.started,
    roundStart: async () => 'fy round start F1',
    items: {
      raise: async entry => void heard.raised.push(entry),
      state: async () => now.item,
      openUnder: async () => {
        if (now.fails) throw new Error('Asks is down');
        return now.open.map(entry => ({ entry, close: async () => void heard.closed.push(entry) }));
      },
    },
    hisPress: async () => {
      if (now.pressFails) throw new Error('Asks is down');
      return now.press;
    },
    ownerOn: async () => {
      if (now.fails) throw new Error('the conversation is not here');
      return now.his;
    },
    note: async (_id, text) => void heard.notes.push(text),
    tell: async (_ferret, text, key, about) => {
      expect(about.task).toBe(ID);
      heard.told.push(text);
      starts.push(about.start);
      keys.push(key);
      return now.bounce ? 'stopped' : undefined;
    },
    warn: message => void warned.push(message),
  };
  return { now, heard, warned, keys, starts, service: new BuiltFirstService(ports) };
};
const QUIET = { notes: [], told: [], raised: [], closed: [] };

describe('whose turn is judged', () => {
  test('a helper’s is never checked by anybody, and one that cannot be read is left to the other checks', async () => {
    const helper = world();
    helper.now.who = { ...LEAD, helper: true };
    expect(await helper.service.turnEnded('f1')).toBe(true);
    const unknown = world();
    unknown.now.who = undefined;
    expect(await unknown.service.turnEnded('f1')).toBe(false);
    expect([helper.heard, unknown.heard]).toEqual([QUIET, QUIET]);
  });

  test('no task is another check’s; a task that is no case is judged and left alone', async () => {
    const none = world();
    none.now.task = undefined;
    expect(await none.service.turnEnded('f1')).toBe(false);
    const built = world({ ...PLANNED, stage: 'built' });
    expect(await built.service.turnEnded('f1')).toBe(true);
    expect([none.heard, built.heard]).toEqual([QUIET, QUIET]);
  });

  test('nothing is said with the Board off, or to a ferret that works without it', async () => {
    const off = world();
    off.now.boardOn = false;
    const skipped = world();
    skipped.now.skipped = true;
    expect([await off.service.turnEnded('f1'), await skipped.service.turnEnded('f1')]).toEqual([true, true]);
    expect([off.heard, skipped.heard]).toEqual([QUIET, QUIET]);
  });
});

describe('when it is sent back', () => {
  test('a turn that changed a file: one line in the history, then one message', async () => {
    const w = world();
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard.notes).toEqual([toldNote('before', 1)]);
    expect(w.heard.told).toHaveLength(1);
    expect(w.heard.told[0]).toStartWith('You changed files, but &F1 has no plan');
    expect(w.keys).toEqual(['built-first-F1-before-1']);
  });

  test('his “Build it” is named with the steps, and a read of it that fails leaves them as ever', async () => {
    const pressed = world();
    pressed.now.press = PRESS;
    await pressed.service.turnEnded('f1');
    expect(pressed.heard.told[0]).toContain('He said "Build it" on ^A9');
    expect(pressed.heard.told[0]).toContain('If the answer says approved, go on at once');

    const unread = world();
    unread.now.press = PRESS;
    unread.now.pressFails = true;
    await unread.service.turnEnded('f1');
    expect(unread.heard.told[0]).toContain("Wait for the owner's yes.");
  });

  test('a shell command counts when git says the file it names was changed; a turn that only reads does not', async () => {
    const wrote = world();
    wrote.now.tail = [person('go'), shell('sed -i s/a/b/ src/card.ts')];
    wrote.now.changed = ['src/card.ts'];
    await wrote.service.turnEnded('f1');
    expect(wrote.heard.told).toHaveLength(1);

    const elsewhere = world();
    elsewhere.now.tail = wrote.now.tail;
    elsewhere.now.changed = ['src/other.ts'];
    const reads = world();
    reads.now.tail = [person('go'), shell('cat src/card.ts')];
    const undated = world();
    undated.now.tail = [shell('sed -i s/a/b/ src/card.ts')];
    for (const w of [elsewhere, reads, undated]) {
      expect(await w.service.turnEnded('f1')).toBe(true);
      expect(w.heard).toEqual(QUIET);
    }
  });

  test('a turn longer than what is read began before its oldest event', async () => {
    const w = world({ stage: 'triage' }, { history: told('before', 1) });
    w.now.tail = [edit('src/card.ts', START)];
    await w.service.turnEnded('f1');
    expect(w.heard.notes).toEqual([toldNote('before', 2)]);
  });

  test('the same turn end twice is one message: a turn from before the last one was judged already', async () => {
    const w = world({ stage: 'triage' }, { history: told('before', 1, '2026-12-24T10:00:05.000Z') });
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard).toEqual(QUIET);
  });

  test('a turn our own message opened is the next time, whatever was edited', async () => {
    const w = world({ stage: 'triage' }, { history: told('before', 1) });
    w.now.tail = [person('Read the queued message file')];
    w.now.pointsAt = true;
    await w.service.turnEnded('f1');
    expect(w.heard.notes).toEqual([toldNote('before', 2)]);
  });
});

/** Minutes before the world's clock (12:00): when the ferret stopped. */
const minutesAgo = (n: number): number => Date.parse('2026-12-24T12:00:00.000Z') - n * 60_000;

describe('a ferret that has stopped cannot be sent back: the owner has it, once', () => {
  test('the send itself finds it stopped: the question comes at once, from the same entry, and the clock raises no second one', async () => {
    const w = world();
    w.now.bounce = true;
    w.now.stoppedAt = minutesAgo(0);
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard.told).toHaveLength(1);
    expect(w.heard.raised).toEqual([builtFirstEntry(ID, 'before')]);
    // The item now stands (the entry is the one that was raised): a later look of the clock asks nothing more.
    w.now.item = 'open';
    w.now.task = { ...(w.now.task as Task), history: told('before', 1, '2026-12-24T11:59:00.000Z') } as Task;
    w.now.stoppedAt = minutesAgo(30);
    await w.service.tidy();
    expect(w.heard.raised).toHaveLength(1);
  });

  test('a ferret that is alive, or one the send reached, is sent back as ever: no question', async () => {
    const reached = world();
    reached.now.stoppedAt = minutesAgo(0);
    await reached.service.turnEnded('f1');
    expect(reached.heard.told).toHaveLength(1);
    expect(reached.heard.raised).toEqual([]);
  });

  test('stopped by the owner or the Warden, or by a limit (the Board may not start it again): nobody is asked, on either road', async () => {
    const turn = world();
    turn.now.bounce = true;
    turn.now.stoppedAt = undefined;
    await turn.service.turnEnded('f1');
    expect(turn.heard.raised).toEqual([]);
    const clock = world({ stage: 'triage' }, { history: told('before', 1, '2026-12-24T11:00:00.000Z') });
    clock.now.stoppedAt = undefined;
    await clock.service.tidy();
    expect(clock.heard.raised).toEqual([]);
  });

  test('never twice for the same change: an item that stands or was answered is the only one', async () => {
    for (const item of ['open', 'answered'] as const) {
      const w = world();
      w.now.bounce = true;
      w.now.stoppedAt = minutesAgo(0);
      w.now.item = item;
      await w.service.turnEnded('f1');
      expect(w.heard.raised).toEqual([]);
    }
  });

  test('the clock: stopped 1 minute = nothing, 10 minutes = one question, and back again before that = nothing', async () => {
    const asks = async (stoppedAt: number | undefined): Promise<readonly string[]> => {
      const w = world({ stage: 'triage' }, { history: told('before', 1, '2026-12-24T11:00:00.000Z') });
      w.now.stoppedAt = stoppedAt;
      await w.service.tidy();
      expect(w.heard.told).toEqual([]);
      return w.heard.raised;
    };
    expect(await asks(minutesAgo(1))).toEqual([]);
    expect(await asks(minutesAgo(9))).toEqual([]);
    expect(await asks(minutesAgo(10))).toEqual([builtFirstEntry(ID, 'before')]);
    expect(await asks(undefined)).toEqual([]);
  });

  test('the clock asks only about work sent back in the last 24 hours: 23 h asks, 25 h does not, a line with no readable time does not', async () => {
    const hours = (n: number): string => new Date(Date.parse('2026-12-24T12:00:00.000Z') - n * 3_600_000).toISOString();
    for (const [at, asks] of [
      [hours(23), true],
      [hours(25), false],
      ['not a time', false],
    ] as const) {
      const w = world({ stage: 'triage' }, { history: told('before', 1, at) });
      w.now.stoppedAt = minutesAgo(60);
      await w.service.tidy();
      expect(w.heard.raised).toEqual(asks ? [builtFirstEntry(ID, 'before')] : []);
    }
  });

  test('a look of the clock that cannot read the tasks says so once and goes on', async () => {
    const w = world({ stage: 'triage' }, { history: told('before', 1) });
    w.now.stoppedAt = minutesAgo(60);
    w.now.casesFail = true;
    await w.service.tidy();
    expect(w.warned).toEqual([
      'the stopped ferrets that left work nobody planned were not looked at: the board cannot be read',
    ]);
    expect(w.heard.raised).toEqual([]);
  });

  test('the clock leaves a task nobody was sent back for, and a ferret that runs, alone', async () => {
    const idle = world({ stage: 'triage' }, { history: told('before', 1) });
    await idle.service.tidy();
    expect(idle.heard.raised).toEqual([]);
    const never = world({ stage: 'triage' });
    never.now.stoppedAt = minutesAgo(60);
    await never.service.tidy();
    expect(never.heard.raised).toEqual([]);
  });
});

describe('a task that stands still', () => {
  const NOTE = 'no plan was written: its ferret was told once to write it';
  const still = (
    over: Partial<Task> = {},
    history: Task['history'] = [] as unknown as Task['history'],
    work: Partial<WorkBlock> = {},
  ) => world({ stage: 'triage', triage: triage({ size: 'small' }), ...work }, { history, ...over });
  const line = (at: string): Task['history'] =>
    [{ seq: 1, at, actor: { kind: 'daemon' }, type: 'note', text: NOTE }] as unknown as Task['history'];

  test('a turn that changed nothing: one line to the ferret, a note first, and the same end twice is one', async () => {
    const w = still();
    w.now.tail = [person('show the time first')];
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard.notes).toEqual([NOTE]);
    expect(w.heard.told).toHaveLength(1);
    expect(w.heard.told[0]).toContain('has no plan yet, and your turn ended without one');
    expect(w.heard.told[0]).toContain('fy task spec --template make');
    expect(w.heard.told[0]).toContain('fy task block');
    expect(w.heard.told[0]).not.toContain('stage F1 built');
    expect(w.keys).toEqual(['stand-still-F1']);
    expect(w.heard.raised).toEqual([]);
  });

  test('an act task gets the same line with its own template; a find-out, a tiny task or one in discovery gets none', async () => {
    const act = world({ kind: 'act', stage: 'triage', triage: triage({ size: 'small' }) } as never);
    act.now.tail = [person('delete the old badges')];
    await act.service.turnEnded('f1');
    expect(act.heard.told[0]).toContain('fy task spec --template act');
    // An act has no "built": it is done.
    expect(act.heard.told[0]).not.toContain('built');
    const findOut = world({ kind: 'find-out', stage: 'triage', triage: triage({ size: 'small' }) } as never);
    const tiny = still({}, [] as never, { triage: triage({ size: 'tiny' }) });
    const discovery = still({}, [] as never, { stage: 'discovery' });
    const askedDiscovery = still({}, [] as never, { triage: triage({ size: 'small', discovery: ['facts'] } as never) });
    for (const w of [findOut, tiny, discovery, askedDiscovery]) {
      w.now.tail = [person('x')];
      await w.service.turnEnded('f1');
      expect(w.heard).toEqual(QUIET);
    }
  });

  test('the turn our line opened ends the same way: the owner has the one question, from its own entry', async () => {
    const w = still({}, line('2026-12-24T09:00:00.000Z'));
    w.now.tail = [
      person(`&${ID} has no plan yet, and your turn ended without one. Write it now: ...`, '2026-12-24T10:00:00.000Z'),
    ];
    await w.service.turnEnded('f1');
    expect(w.heard.raised).toEqual([stillEntry(ID)]);
    expect(w.heard.told).toEqual([]);
  });

  test('a turn the owner opened, or the turn the line was about seen twice, never raises it', async () => {
    const talk = still({}, line('2026-12-24T09:00:00.000Z'));
    talk.now.tail = [person('how big is it?', '2026-12-24T10:00:00.000Z')];
    const twice = still({}, line('2026-12-24T10:30:00.000Z'));
    twice.now.tail = [
      person(`&${ID} has no plan yet, and your turn ended without one. Write it now: ...`, '2026-12-24T10:00:00.000Z'),
    ];
    for (const w of [talk, twice]) {
      await w.service.turnEnded('f1');
      expect(w.heard).toEqual(QUIET);
    }
  });

  test('silent: it waits (a question, a dependency, a block, open parts), round P has it, the Board is off, or a helper holds it', async () => {
    const asked = still();
    asked.now.asked = true;
    const depends = still({ dependsOn: [{ task: { id: 'F9' }, kind: 'blocks' }] as never });
    const blocked = still({ blocked: { kind: 'external', reason: 'x' } as never });
    const parts = still();
    parts.now.cases = [
      parts.now.task as Task,
      {
        ...(parts.now.task as Task),
        id: 'F2' as TaskId,
        parent: { id: ID } as never,
        work: { kind: 'make', stage: 'work' } as never,
      },
    ];
    const open = still();
    open.now.item = 'open';
    const sentBack = still({}, told('before', 1));
    const off = still();
    off.now.boardOn = false;
    const helper = still();
    helper.now.who = { ...LEAD, helper: true };
    for (const w of [asked, depends, blocked, parts, open, sentBack, off, helper]) {
      w.now.tail = [person('and now?')];
      await w.service.turnEnded('f1');
      expect(w.heard.told).toEqual([]);
      expect(w.heard.raised).toEqual([]);
    }
  });

  test('a ferret that stopped after the line: the clock asks once, a make task as well as an act, never for old work, a short stop or a task that waits', async () => {
    for (const work of [{}, { kind: 'act' }] as const) {
      const w = still({}, line('2026-12-24T11:00:00.000Z'), work as never);
      w.now.stoppedAt = minutesAgo(30);
      await w.service.tidy();
      expect(w.heard.raised).toEqual([stillEntry(ID)]);
    }
    const short = still({}, line('2026-12-24T11:00:00.000Z'));
    short.now.stoppedAt = minutesAgo(5);
    const old = still({}, line('2026-12-22T11:00:00.000Z'));
    old.now.stoppedAt = minutesAgo(30);
    const waits = still(
      { dependsOn: [{ task: { id: 'F9' }, kind: 'blocks' }] as never },
      line('2026-12-24T11:00:00.000Z'),
    );
    waits.now.stoppedAt = minutesAgo(30);
    for (const w of [short, old, waits]) {
      await w.service.tidy();
      expect(w.heard.raised).toEqual([]);
    }
  });

  test('the question stays open while the task stands still, closes when it moved on, and its press tells the ferret to write the plan', async () => {
    const act = still({}, [] as never, { kind: 'act' } as never);
    act.now.open = [stillEntry(ID)];
    await act.service.tidy();
    expect(act.heard.closed).toEqual([]);
    const moved = world({ stage: 'work', triage: triage({ size: 'small' }), spec: APPROVED_SPEC });
    moved.now.open = [stillEntry(ID)];
    await moved.service.tidy();
    expect(moved.heard.closed).toEqual([stillEntry(ID)]);
    const press = still({}, [] as never, { kind: 'act' } as never);
    expect(await press.service.answered({ id: ID, kind: 'before', still: true }, REVIEW_IT, 'ans1', true)).toBe(
      'applied',
    );
    expect(press.heard.told[0]).toContain('fy task spec --template act');
    expect(press.heard.told[0]).not.toContain('Keep what you wrote');
  });

  test('files changed with no plan while the question stands: that question closes and the one about the files comes', async () => {
    const w = still({}, line('2026-12-24T09:00:00.000Z'));
    w.now.open = [stillEntry(ID)];
    w.now.tail = [person('go', '2026-12-24T10:00:00.000Z'), edit('src/card.ts', '2026-12-24T10:00:01.000Z')];
    await w.service.turnEnded('f1');
    expect(w.heard.told).toHaveLength(1);
    w.now.task = { ...(w.now.task as Task), history: told('before', 2) } as Task;
    await w.service.turnEnded('f1');
    expect(w.heard.raised).toEqual([builtFirstEntry(ID, 'before')]);
    expect(w.heard.closed).toEqual([stillEntry(ID)]);
  });
});

describe('after two messages the owner has it', () => {
  test('one item, and none while one stands or was answered', async () => {
    const w = world({ stage: 'triage' }, { history: told('before', 2) });
    await w.service.turnEnded('f1');
    expect(w.heard).toEqual({ ...QUIET, raised: [builtFirstEntry(ID, 'before')] });

    const answered = world({ stage: 'triage' }, { history: told('before', 2) });
    answered.now.item = 'answered';
    await answered.service.turnEnded('f1');
    expect(answered.heard).toEqual(QUIET);
  });

  test('at work where no review can run there is one thing to know, once', async () => {
    const first = world(PLANNED);
    first.now.rounds = NO_CHANGE;
    await first.service.turnEnded('f1');
    expect(first.heard.told[0]).toContain('no review can run here');
    const again = world(PLANNED, { history: told('work', 1) });
    again.now.rounds = NO_CHANGE;
    expect(await again.service.turnEnded('f1')).toBe(true);
    expect(again.heard).toEqual(QUIET);
  });
});

describe('at work it is a case only when it is known that nobody looks', () => {
  test('no round was ever started: it is told how to start them', async () => {
    const w = world(PLANNED);
    await w.service.turnEnded('f1');
    expect(w.heard.told[0]).toContain('fy round start F1');
  });

  test.each<[string, Partial<ReturnType<typeof world>['now']>]>([
    ['a round passed it', { standing: { kind: 'passed', specVersion: 1 } }],
    ['the marks cannot be read', { standing: { kind: 'unreadable' } }],
    ['it was decided that no loop builds it', { standing: { kind: 'no-loop' } }],
    ['nobody can say whether one can run', { rounds: { kind: 'unknown', why: 'git is slow', later: true } }],
    ['rounds were started', { started: true }],
    ['nobody can say whether they were', { started: undefined }],
  ])('%s: nothing is said', async (_name, facts) => {
    const w = world(PLANNED);
    Object.assign(w.now, facts);
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard).toEqual(QUIET);
  });

  test('a built task decided no loop is told nothing: nobody has to start rounds', async () => {
    const w = world(PLANNED);
    w.now.standing = { kind: 'no-loop' };
    expect(await w.service.turnEnded('f1')).toBe(true);
    expect(w.heard).toEqual(QUIET);
  });

  test('a change with no plan decided no loop is still told: no loop is no way round the yes, and no round is started', async () => {
    const w = world();
    w.now.standing = { kind: 'no-loop' };
    await w.service.turnEnded('f1');
    const [said = ''] = w.heard.told;
    expect(said).toContain('has no plan the owner said yes to');
    expect(said).toContain('Then build it, run its checks');
    expect(said).not.toContain('round start');
    expect(said).not.toContain('No review can run here');
  });

  test('with rounds switched off a task with no plan is still told, with no word of rounds', async () => {
    const w = world();
    w.now.standing = { kind: 'off' };
    await w.service.turnEnded('f1');
    expect(w.heard.told[0]).toContain('has no plan the owner said yes to. Do not build on.');
    expect(w.heard.told[0]).not.toMatch(/loop|round|review/iu);
  });
});

describe('a move to work on the owner’s own word', () => {
  const REASON = 'the owner said: "just do it, no plan"';

  test('his whole sentence comes back when it gives that leave', async () => {
    const w = world();
    w.now.his = ['Show the time first.', 'ok just do it, no plan'];
    expect(await w.service.onHisWord('f1', ID, 'work', REASON)).toBe('ok just do it, no plan');
  });

  test('a move that claims nothing, or a task that is gone, is left to the ordinary rules', async () => {
    const w = world();
    expect(await w.service.onHisWord('f1', ID, 'work', 'it is small')).toBeUndefined();
    w.now.task = undefined;
    expect(await w.service.onHisWord('f1', ID, 'work', REASON)).toBeUndefined();
  });

  test('refused when his sentence does not say so, and when it cannot be read', async () => {
    const w = world();
    w.now.his = ['Never just do it, no plan is no way to work.'];
    await expect(w.service.onHisWord('f1', ID, 'work', REASON)).rejects.toThrow('is not his leave to begin &F1');
    w.now.fails = true;
    await expect(w.service.onHisWord('f1', ID, 'work', REASON)).rejects.toThrow('the conversation is not here');
  });
});

describe('an item whose task moved on closes itself', () => {
  const BEFORE = builtFirstEntry(ID, 'before');
  const WORK = builtFirstEntry(ID, 'work');

  test.each<[string, Partial<WorkBlock>, string, boolean | undefined, boolean]>([
    ['still no plan', { stage: 'triage' }, BEFORE, false, false],
    ['the plan was written', { stage: 'spec', triage: triage(), spec: APPROVED_SPEC }, BEFORE, false, true],
    ['still at work with no round', PLANNED, WORK, false, false],
    ['nobody can say whether a round was started', PLANNED, WORK, undefined, false],
    ['its rounds were started', PLANNED, WORK, true, true],
    ['an entry of somebody else', { stage: 'built' }, 'built-first:nonsense', false, false],
  ])('%s', async (_name, work, entry, started, closes) => {
    const w = world(work);
    w.now.open = [entry];
    w.now.started = started;
    await w.service.tidy();
    expect(w.heard.closed).toEqual(closes ? [entry] : []);
  });

  test('a failure is a warning, never a throw', async () => {
    const w = world();
    w.now.fails = true;
    await w.service.tidy();
    expect(w.warned).toEqual(['the items about work nobody planned were not looked at: Asks is down']);
  });
});

describe('the owner’s answer', () => {
  const asked = { id: ID, kind: 'before' } as const;

  test('is refused for a task that is gone, and only checked before it is recorded', async () => {
    const w = world();
    expect(await w.service.answered(asked, REVIEW_IT, 'a1', false)).toBe('applied');
    expect(w.heard).toEqual(QUIET);
    w.now.task = undefined;
    expect(await w.service.answered(asked, REVIEW_IT, 'a1', true)).toEqual({
      refused: 'that task is gone',
      kind: 'gone',
    });
  });

  test('“Leave it”: a line in the history and a word to the lead', async () => {
    const w = world();
    expect(await w.service.answered(asked, LEAVE_OPEN, 'a1', true)).toBe('applied');
    expect(w.heard.notes).toEqual(['the owner leaves it as it is: nobody else has looked at it']);
    expect(w.heard.told).toEqual(['The owner leaves &F1 as it is. Ask nothing about it yourself.']);
    // A word, no work: a lead that ended is not started for it.
    expect(w.starts).toEqual([false]);
  });

  test('“Have it reviewed”: the lead gets the steps, unless the task moved on or nobody can say what is missing', async () => {
    const w = world({ stage: 'triage' }, { assignee: null });
    expect(await w.service.answered(asked, REVIEW_IT, 'a1', true)).toBe('applied');
    expect(w.heard.told[0]).toStartWith('The owner wants somebody else to look at &F1.');
    expect(w.heard.told[0]).toContain('fy task spec F1');
    expect(w.starts).toEqual([true]);

    const moved = world(PLANNED);
    const unread = world();
    unread.now.who = undefined;
    for (const each of [moved, unread]) {
      expect(await each.service.answered(asked, REVIEW_IT, 'a1', true)).toBe('applied');
      expect(each.heard).toEqual({ ...QUIET, notes: ['the owner wants somebody else to look at it'] });
    }
  });

  test('what he writes instead reaches the task’s lead, and nobody when the task is gone', async () => {
    for (const assignee of ['f1', null]) {
      const w = world({ stage: 'triage' }, { assignee });
      await w.service.wrote(ID, 'show it first', 'a1');
      expect(w.heard.told).toEqual(['The owner wrote about &F1, which nobody else has looked at: show it first']);
      expect(w.starts).toEqual([true]);
    }
    const gone = world();
    gone.now.task = undefined;
    await gone.service.wrote(ID, 'show it first', 'a1');
    expect(gone.heard).toEqual(QUIET);
  });
});
