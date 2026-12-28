import { describe, expect, it } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  askedAt,
  askedLater,
  FIRST_MESSAGE,
  HeldReady,
  type HeldReadyPorts,
  type HisMessage,
  isHeldReady,
  isUntouched,
  shown,
} from '../../../daemon/lib/board/held-ready.ts';
import { BoardError, withEvent } from '../../../daemon/lib/board/index.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/index.ts';
import { triage } from '../work/fixtures.ts';
import { AGENT_ASK, boardTask, NOW } from './support.ts';

const F1 = 'F1' as TaskId;
const QUESTION = 'On which day do we get new fruit?';

/** The task the daemon made for a first message. */
const first = (over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F1',
    title: 'Day of New Fruit',
    owner: 'solo',
    ask: { text: QUESTION, source: FIRST_MESSAGE },
    askedBy: 'person',
    visibility: 'public',
    visibilitySource: 'default',
    ...over,
  });

const hers = (event: TranscriptEvent): TranscriptEvent => ({ ...event, timestamp: NOW });
const his = hers({ kind: 'message', role: 'user', text: QUESTION });
const said = hers({ kind: 'message', role: 'assistant', text: 'On Tuesdays.' });
const read = hers({
  kind: 'tool-call',
  role: 'assistant',
  call: { id: '1', name: 'Read', input: { file_path: '/a' } },
});
const edit = hers({
  kind: 'tool-call',
  role: 'assistant',
  call: { id: '2', name: 'Edit', input: { file_path: '/a' } },
});

const world = (task: Task, events: readonly TranscriptEvent[], over: Partial<HeldReadyPorts> = {}) => {
  const state = { task, events, notes: [] as string[], warnings: [] as string[], writes: 0 };
  const subject = new HeldReady({
    focusOf: async () => ({ id: state.task.id }),
    get: async id => (id === state.task.id ? state.task : undefined),
    tail: async () => state.events,
    write: async (_id, next) => {
      const written = next(state.task);
      if (written === null) return;
      state.writes += 1;
      state.task = written === state.task ? { ...written, visibility: 'public' } : written;
    },
    note: async (_id, text) => {
      state.notes.push(text);
      state.task = withEvent(
        shown(state.task, state.task),
        { type: 'note', text },
        { now: NOW, actor: { kind: 'daemon' } },
      );
    },
    later: async () => [],
    warn: message => state.warnings.push(message),
    ...over,
  });
  return { state, subject };
};

describe('the task of a first message', () => {
  it('should be out of sight only as the daemon made it: nobody else’s private task is', () => {
    const hidden = first({ visibility: 'private' });
    expect(isHeldReady(hidden)).toBe(true);
    expect(isHeldReady(first())).toBe(false);
    expect(isHeldReady({ ...hidden, visibilitySource: 'chosen' as never })).toBe(false);
    expect(isHeldReady({ ...hidden, ask: AGENT_ASK })).toBe(false);
    expect(isHeldReady({ ...hidden, work: { kind: 'make', stage: 'work', triage: triage() } })).toBe(false);
    expect(isHeldReady({ ...hidden, dropped: { reason: 'no', at: NOW } })).toBe(false);
  });

  it('should be untouched only while nothing was ever written on it', () => {
    expect(isUntouched(first())).toBe(true);
    expect(isUntouched(first({ files: ['a.ts'] as never }))).toBe(false);
    expect(isUntouched(first({ links: { prs: [], branch: 'fruit', commits: [], docs: [] } }))).toBe(false);
    expect(isUntouched(withEvent(first(), { type: 'note', text: 'x' }, { now: NOW, actor: { kind: 'daemon' } }))).toBe(
      false,
    );
  });

  it('should be shown by the write of a task that was out of sight, and by no other', () => {
    const hidden = first({ visibility: 'private' });
    expect(shown(hidden, hidden).visibility).toBe('public');
    const triaged = { ...hidden, work: { ...hidden.work, stage: 'work' as const, triage: triage() } };
    expect(shown(hidden, triaged)).toEqual({ ...triaged, visibility: 'public' });
    // What somebody chose stays.
    const chosen = { ...triaged, visibilitySource: 'chosen' as const };
    expect(shown(hidden, chosen)).toBe(chosen);
    expect(shown(undefined, hidden)).toBe(hidden);
    expect(shown(first(), hidden)).toBe(hidden);
  });
});

describe('the end of a turn', () => {
  it('should take the task out of sight when it only read and answered, and write that once', async () => {
    const { state, subject } = world(first(), [his, read, said]);
    await subject.turnEnded('solo');
    await subject.turnEnded('solo');
    expect(isHeldReady(state.task)).toBe(true);
    expect(state.writes).toBe(1);
    expect(await subject.isPlainAnswer('solo')).toBe(true);
  });

  it('should leave it in sight, or bring it back, when no reply came', async () => {
    const { state, subject } = world(first({ visibility: 'private' }), [his, read]);
    await subject.turnEnded('solo');
    expect(state.task.visibility).toBe('public');
    expect(state.notes).toEqual([]);
  });

  it('should bring it back for good when something was done, and never take it out of sight again', async () => {
    const { state, subject } = world(first({ visibility: 'private' }), [his, edit, said]);
    await subject.turnEnded('solo');
    expect(state.task.visibility).toBe('public');
    expect(state.notes).toEqual(['work began on it before anybody triaged it']);
    expect(await subject.isPlainAnswer('solo')).toBe(false);

    state.events = [his, read, said];
    await subject.turnEnded('solo');
    expect(isHeldReady(state.task)).toBe(false);
  });

  it('should say from when on the words are about the work', async () => {
    const later = '2026-09-02T09:00:00.000Z';
    const { state, subject } = world(first(), [his, edit, said], {
      later: async () => [{ text: 'Then paint the box.', at: later }],
    });
    await subject.turnEnded('solo');
    expect(askedAt(state.task)).toBe(later);
    expect(askedAt(first())).toBeUndefined();
  });

  it('should leave every other task alone, and never fail the end of a turn', async () => {
    const other = world(boardTask({ id: 'F1', ask: AGENT_ASK }), [his, read, said]);
    await other.subject.turnEnded('solo');
    expect(other.state.writes).toBe(0);
    expect(await other.subject.isPlainAnswer('solo')).toBe(false);

    const broken = world(first(), [], {
      tail: async () => {
        throw new Error('the conversation is closed');
      },
    });
    await broken.subject.turnEnded('solo');
    expect(broken.state.warnings.join()).toContain('the conversation is closed');
    expect(broken.state.task.visibility).toBe('public');
    expect(await broken.subject.isPlainAnswer('solo')).toBe(false);
  });

  it('should warn of a write that fails, but not of a rule of the board, and never fail the end of a turn', async () => {
    for (const [error, warned] of [
      [new Error('the disk is full'), 1],
      [new BoardError('version-conflict', 'somebody wrote it first'), 0],
    ] as const) {
      const write = async () => await Promise.reject(error);
      const { subject, state } = world(first(), [his, read, said], { write });
      await subject.turnEnded('solo');
      expect([state.task.visibility, state.warnings.length]).toEqual(['public', warned]);
    }
  });
});

describe('what the owner wrote later', () => {
  const at = NOW;
  const after = (...texts: string[]): readonly HisMessage[] => texts.map(text => ({ text, at }));

  it('should be added to the ask, never in place of the first words, and name the task when nobody did', () => {
    const task = first({ ask: { text: 'Can we delete the old accounts?', source: FIRST_MESSAGE }, title: 'New work' });
    const next = askedLater(task, after('yes, go', 'Paint the garden box green please'), 1_000);
    expect(next.ask.text).toBe('Can we delete the old accounts?\n\nyes, go\n\nPaint the garden box green please');
    expect(next.title).not.toBe('New work');
  });

  it('should keep the first and the newest words when it gets too long', () => {
    const text = askedLater(first(), after('a'.repeat(60), 'b'.repeat(40)), 100).ask.text;
    expect(text.length).toBeLessThanOrEqual(100);
    expect(text.startsWith(QUESTION)).toBe(true);
    expect(text.endsWith('b'.repeat(40))).toBe(true);
    const cut = askedLater(first(), after('c'.repeat(300)), 100).ask.text;
    expect(cut.length).toBeLessThanOrEqual(100);
    expect(cut.startsWith(QUESTION)).toBe(true);
  });

  it('should change nothing without news, on a triaged task, or on another ask', () => {
    const task = first();
    expect(askedLater(task, [], 100)).toBe(task);
    expect(askedLater(task, after('  ', QUESTION), 100)).toBe(task);
    const other = boardTask({ id: F1, ask: AGENT_ASK });
    expect(askedLater(other, after('more'), 100)).toBe(other);
  });
});

describe('a done nobody heard: whether its ferret only answered a question', () => {
  it('should say yes, no, or that the conversation cannot be read, which is no answer', async () => {
    expect(await world(first(), [his, read, said]).subject.wasPlainAnswer('solo')).toBe(true);
    expect(await world(first(), [his, edit, said]).subject.wasPlainAnswer('solo')).toBe(false);
    expect(await world(first(), [], { tail: async () => undefined }).subject.wasPlainAnswer('solo')).toBe('unread');
    const broken = async () => await Promise.reject(new Error('no journal'));
    expect(await world(first(), [], { tail: broken }).subject.wasPlainAnswer('solo')).toBe('unread');
  });

  it('should not read a conversation for a task that is work already', async () => {
    const tail = async () => await Promise.reject(new Error('nobody asks'));
    expect(await world(first({ ask: AGENT_ASK }), [], { tail }).subject.wasPlainAnswer('solo')).toBe(false);
  });

  it('should write nothing when the live turn cannot be read, and judge it all at the next one', async () => {
    for (const [then, hidden, notes] of [
      [[his, read, said], true, []],
      [[his, edit, said], false, ['work began on it before anybody triaged it']],
    ] as const) {
      let events: readonly TranscriptEvent[] | undefined;
      const { subject, state } = world(first(), [], { tail: async () => events });
      const before = state.task;
      await subject.turnEnded('solo');
      expect(state.task).toBe(before);
      expect([state.writes, state.notes, state.warnings]).toEqual([0, [], []]);
      expect(await subject.isPlainAnswer('solo')).toBe(false);
      events = then;
      await subject.turnEnded('solo');
      expect([isHeldReady(state.task), state.notes]).toEqual([hidden, [...notes]]);
    }
  });

  it('should bring one that is out of sight back when the turn cannot be read, with no word of work: a ferret may be at it', async () => {
    const closed = async () => await Promise.reject(new Error('the conversation is closed'));
    for (const [tail, warned] of [
      [async () => undefined, 0],
      [closed, 1],
    ] as const) {
      const { subject, state } = world(first({ visibility: 'private' }), [], { tail });
      await subject.turnEnded('solo');
      expect([state.task.visibility, state.notes, state.warnings.length]).toEqual(['public', [], warned]);
    }
  });
});
