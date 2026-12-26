import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { markLoop, sayLoopsStand } from '../../../daemon/lib/work/loop-stands.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workTask } from '../../support/work.ts';

const ID = 'F1' as TaskId;
const OTHER = 'F2' as TaskId;
const yes = { loop: 'yes' } as LoopDecision;

/** One machine over several starts: `start(on)` is a start of the daemon with Loops on or off. */
const machine = (tasks: readonly Task[] = [workTask({}, { id: ID, assignee: 'f1' })]) => {
  const held = new Map(tasks.map(task => [task.id as string, task]));
  const decisions = new MemoryLoopDecisions();
  decisions.rows.set(ID, yes);
  const sent: { ferret: string; text: string; key: string; start: boolean }[] = [];
  const warned: string[] = [];
  const now = { noteFails: false, gone: false };
  const get = async (id: TaskId) => (now.gone ? undefined : held.get(id));
  const note = async (id: TaskId, text: string): Promise<void> => {
    if (now.noteFails) throw new Error('the disk is full');
    const task = held.get(id) as Task;
    const event = {
      seq: task.history.length + 1,
      at: '2026-12-25T10:00:00.000Z',
      actor: { kind: 'daemon' },
      type: 'note',
      text,
    };
    held.set(id, { ...task, history: [...task.history, event] } as Task);
  };
  const warn = (message: string): void => void warned.push(message);
  /** Loops says whether a loop runs on the task now. */
  const runs = async (on: boolean): Promise<void> => await markLoop({ get, note, warn }, ID, on);
  const start = async (on: boolean): Promise<void> => {
    if (decisions.mode !== 'unreadable') decisions.mode = on ? 'on' : 'off';
    await sayLoopsStand({
      loopsOn: () => on,
      atWork: async () => [...held.values()],
      ...{ get, decisions, note, warn },
      tell: async (ferret, text, key, about) => {
        sent.push({ ferret, text, key, start: about.start });
      },
    });
  };
  const notes = (id: TaskId = ID) =>
    (held.get(id)?.history ?? []).flatMap(event => (event.type === 'note' ? [event.text] : []));
  return { start, runs, sent, warned, notes, decisions, now };
};

describe('a task whose loop stands still', () => {
  test('its holder is told once to go on without, however often the daemon starts', async () => {
    const m = machine();
    await m.start(false);
    await m.start(false);
    expect(m.notes()).toEqual(['Loops is off: the loop of this task stands still, and its ferret goes on without it']);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ ferret: 'f1', start: false });
    expect(m.sent[0]?.text).toContain('stands still and nobody wakes you. Go on without it');
    expect(m.sent[0]?.text).toContain('fy task stage F1 built');
  });

  test('switched on again it is told that too, and a second switch-off is said again under a key of its own', async () => {
    const m = machine();
    await m.start(false);
    await m.start(true);
    await m.start(true);
    await m.start(false);
    expect(m.sent.map(each => each.text.split('.')[0])).toEqual([
      'Loops is off on this machine, so the loop of &F1 stands still and nobody wakes you',
      'Loops is on again',
      'Loops is off on this machine, so the loop of &F1 stands still and nobody wakes you',
    ]);
    expect(new Set(m.sent.map(each => each.key)).size).toBe(3);
    expect(m.sent[1]?.text).toContain('fy round status F1');
  });

  test('says nothing with Loops on all along, for no loop, for no answer, and for an answer nobody can read', async () => {
    const on = machine();
    await on.start(true);
    const none = machine();
    none.decisions.rows.set(ID, { loop: 'no' } as LoopDecision);
    await none.start(false);
    const unasked = machine();
    unasked.decisions.rows.clear();
    await unasked.start(false);
    const damaged = machine();
    damaged.decisions.mode = 'unreadable';
    await damaged.start(false);
    const gone = machine();
    gone.now.gone = true;
    await gone.start(false);
    for (const each of [on, none, unasked, damaged, gone])
      expect([...each.sent, ...each.notes(), ...each.warned]).toEqual([]);
  });

  test('a loop that took the task is known by the line it left, with no answer kept, and one that ended is not', async () => {
    const m = machine();
    m.decisions.rows.clear();
    await m.runs(false);
    expect(m.notes()).toEqual([]);
    await m.runs(true);
    await m.runs(true);
    expect(m.notes()).toEqual(['A loop works on this task now']);
    await m.start(false);
    expect(m.sent).toHaveLength(1);
    expect(m.notes().at(-1)).toContain('Loops is off');

    const ended = machine();
    await ended.runs(true);
    await ended.runs(false);
    expect(ended.notes()).toEqual(['A loop works on this task now', 'The loop of this task has ended']);
    // The answer an older build kept says yes, and the newer line is the truer one.
    await ended.start(false);
    expect(ended.sent).toEqual([]);
  });

  test('a line that cannot be written is warned about and written the next time', async () => {
    const m = machine();
    m.now.noteFails = true;
    await m.runs(true);
    expect(m.warned).toHaveLength(1);
    expect(m.warned[0]).toContain('F1');
    m.now.noteFails = false;
    await m.runs(true);
    expect(m.notes()).toEqual(['A loop works on this task now']);
    m.now.gone = true;
    await m.runs(false);
    expect(m.warned).toHaveLength(1);
  });

  test('a task nobody holds keeps the line alone, and one that fails is warned about while the next is told', async () => {
    const free = machine([workTask({}, { id: ID, assignee: null })]);
    await free.start(false);
    expect(free.notes()).toHaveLength(1);
    expect(free.sent).toEqual([]);

    const two = machine([workTask({}, { id: ID, assignee: 'f1' }), workTask({}, { id: OTHER, assignee: 'f2' })]);
    two.decisions.rows.set(OTHER, yes);
    two.now.noteFails = true;
    await two.start(false);
    expect(two.warned).toHaveLength(2);
    expect(two.warned[0]).toContain('F1');
    // The message has a key, so the next start sends it as the same one.
    two.now.noteFails = false;
    await two.start(false);
    expect(two.notes(OTHER)).toHaveLength(1);
    expect(two.sent.filter(each => each.ferret === 'f2').map(each => each.key)).toEqual([
      'loop-stands-F2-0',
      'loop-stands-F2-0',
    ]);
  });
});
