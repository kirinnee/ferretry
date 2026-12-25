import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { sayLoopsStand } from '../../../daemon/lib/work/loop-stands.ts';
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
  const start = async (on: boolean): Promise<void> => {
    if (decisions.mode !== 'unreadable') decisions.mode = on ? 'on' : 'off';
    await sayLoopsStand({
      loopsOn: () => on,
      atWork: async () => [...held.values()],
      get: async id => (now.gone ? undefined : held.get(id)),
      decisions,
      note: async (id, text) => {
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
      },
      tell: async (ferret, text, key, about) => {
        sent.push({ ferret, text, key, start: about.start });
      },
      warn: message => {
        warned.push(message);
      },
    });
  };
  const notes = (id: TaskId = ID) =>
    (held.get(id)?.history ?? []).flatMap(event => (event.type === 'note' ? [event.text] : []));
  return { start, sent, warned, notes, decisions, now };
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
