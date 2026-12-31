/** WHAT HAPPENED WAITS FOR THE LEAD'S NEXT MESSAGE: several in one, each once, to who leads the task now, and never about a task that moved on. */
import { describe, expect, it } from 'bun:test';
import type { NewsLine, Task, TaskId } from '../../contract/index.ts';
import { LeadNews } from '../../daemon/lib/lead-news/service.ts';
import {
  begunLine,
  endedLine,
  helperDoneLine,
  helperLeftLine,
  helperOnLine,
  helperUnderLine,
  mergedLine,
  newsWords,
  partFreeLine,
  staysLine,
  toldLine,
  waitsLine,
  beganLine,
} from '../../daemon/lib/lead-news/words.ts';
import { boardTask } from '../support/board.ts';

const task = (id: string, over: Partial<Task> = {}): Task =>
  boardTask({ id: id as TaskId, work: { kind: 'make', stage: 'work' }, ...over });

/** `above`: who started whom; `over`: who has ended for good. `asked`: whose end was looked up. */
const rig = (tasks: readonly Task[], above: Readonly<Record<string, string>> = {}) => {
  const world = {
    ...{ tasks: [...tasks], lines: [] as readonly NewsLine[], writes: 0, asked: [] as string[] },
    ...{ over: new Set<string>(), unread: false, ms: 0, slow: 0 },
  };
  const news = new LeadNews({
    serial: { run: async (_key, work) => await work() },
    lines: async () => world.lines,
    keep: async lines => {
      world.writes += 1;
      world.lines = lines;
    },
    tasks: async ids => {
      world.ms += world.slow;
      return world.tasks.filter(each => ids.includes(each.id));
    },
    lineage: async ferret => {
      const line = [ferret];
      for (let next = above[ferret]; next !== undefined; next = above[next]) line.push(next);
      return line;
    },
    isOver: async ferret => {
      world.asked.push(ferret);
      if (world.unread) throw new Error('not all ferrets could be read yet');
      return world.over.has(ferret);
    },
    nowMs: () => world.ms,
  });
  return { world, news };
};

describe('what the lead reads when the Board moves nothing for it', () => {
  it('should name the ferret that ended and the one command that takes its task', () => {
    expect(helperLeftLine(task('F3'), ':wren')).toBe(':wren has ended and still has &F3 (next: fy task claim F3).');
  });

  it('should say that a part may begin, with the move that begins it', () => {
    expect(partFreeLine(task('F3'))).toBe('&F3 may begin now (next: fy task stage F3 work).');
  });
});

describe('the lines that wait', () => {
  it('should go to the lead of their tasks in one, once', async () => {
    const [one, two] = [task('F1'), task('F2')];
    const { world, news } = rig([one, two]);
    await news.add(one, 'merged', mergedLine(one, [1]));
    await news.add(two, 'merged', mergedLine(two, [2]));
    expect(await news.take('stranger')).toBeUndefined();
    expect(world.lines).toHaveLength(2);
    expect(await news.take('lead')).toBe(
      'Since your last turn: PR #1 of &F1 merged; it stands at work (next: fy task stage F1 built). PR #2 of &F2 merged; it stands at work (next: fy task stage F2 built).',
    );
    expect(await news.take('lead')).toBeUndefined();
  });

  it('should be one for the same thing about a task, the newest', async () => {
    const { world, news } = rig([task('F1')]);
    await news.add(task('F1'), 'done-child', 'first.');
    await news.add(task('F1'), 'done-child', 'second.');
    expect(world.lines.map(line => line.line)).toEqual(['second.']);
  });

  it('should stay while the scheduler lets the task wait for a slot, for no lead moved it then', async () => {
    const { world, news } = rig([task('F1')]);
    await news.add(task('F1'), 'waits', waitsLine(task('F1'), 'the owner has not said yes to its plan'), true);
    const waiting = task('F1', { work: { kind: 'make', stage: 'stalled', resumeTo: 'work' } });
    world.tasks = [waiting];
    expect(await news.take('lead')).toBe('Since your last turn: &F1 waits: the owner has not said yes to its plan.');
    await news.add(waiting, 'waits', 'said while it waits.', true);
    world.tasks = [task('F1')];
    expect(await news.take('lead')).toBe('Since your last turn: said while it waits.');
    await news.add(waiting, 'waits', 'said and moved.', true);
    world.tasks = [
      task('F1', { work: { kind: 'make', stage: 'stalled', resumeTo: 'work', ownerHold: 'yes' } as never }),
    ];
    expect(await news.take('lead')).toBeUndefined();
  });

  it('should be dropped once the task moved, was dropped or is gone, or somebody is on it', async () => {
    const [moved, dropped, gone, held] = [task('F1'), task('F2'), task('F3'), task('F4')];
    const { world, news } = rig([]);
    for (const each of [moved, dropped, gone]) await news.add(each, 'merged', 'a line.');
    await news.add(held, 'begun', begunLine(held), true);
    world.tasks = [
      task('F1', { work: { kind: 'make', stage: 'built' } }),
      task('F2', { dropped: { at: '2026-11-06T09:00:00.000Z', by: { kind: 'owner' }, reason: 'no' } as never }),
      task('F4', { assignee: 'child' }),
    ];
    expect(await news.take('lead')).toBeUndefined();
    expect(world.lines).toEqual([]);
  });

  it('should go to the nearest one above a lead that ended for good, and wait while nobody can tell', async () => {
    const { world, news } = rig([task('F1', { owner: 'kit' })], { kit: 'lead', lead: 'top' });
    await news.add(task('F1', { owner: 'kit' }), 'merged', 'F1.');
    expect(await news.take('lead')).toBeUndefined();
    world.over.add('kit');
    world.unread = true;
    expect(await news.take('lead')).toBeUndefined();
    world.unread = false;
    expect(await news.take('top')).toBeUndefined();
    expect(await news.take('lead')).toBe('Since your last turn: F1.');
    // It said done, and somebody writes to it again.
    await news.add(task('F1', { owner: 'kit' }), 'merged', 'F1 again.');
    expect(await news.take('kit')).toBe('Since your last turn: F1 again.');
  });

  it('should ask how nobody ended where a ferret has no part in the lines, and still give it its own', async () => {
    const others = Array.from({ length: 200 }, (_, at) =>
      task(`F${String(at + 1)}`, { owner: `gone${String(at % 100)}` }),
    );
    const { world, news } = rig([...others, task('F900')]);
    for (const each of others) await news.add(each, 'merged', `${each.id}.`);
    for (let at = 0; at < 100; at += 1) world.over.add(`gone${String(at)}`);
    await news.add(task('F900'), 'merged', 'F900.');
    world.asked = [];
    expect(await news.take('stranger')).toBeUndefined();
    expect(await news.take('lead')).toBe('Since your last turn: F900.');
    expect(world.asked).toEqual([]);
    expect(world.lines).toHaveLength(200);
  });

  it('should stay for the next message where the word comes too late for this one', async () => {
    const { world, news } = rig([task('F1')]);
    await news.add(task('F1'), 'merged', 'F1.');
    world.slow = 1_200;
    expect(await news.take('lead')).toBeUndefined();
    world.slow = 0;
    expect(await news.take('lead')).toBe('Since your last turn: F1.');
  });

  it('should come eight at a time', async () => {
    const tasks = Array.from({ length: 10 }, (_, at) => task(`F${String(at + 1)}`));
    const { news } = rig(tasks);
    for (const each of tasks) await news.add(each, 'merged', `${each.id}.`);
    expect(await news.take('lead')).toBe('Since your last turn: F1. F2. F3. F4. F5. F6. F7. F8.');
    expect(await news.take('lead')).toBe('Since your last turn: F9. F10.');
  });
});

describe('what a line says', () => {
  it('should be what happened and the one command that is the lead’s own', () => {
    const f12 = task('F12');
    expect(mergedLine(f12, [7], ' with red checks', 'run the check its plan names')).toBe(
      'PR #7 of &F12 merged with red checks; it stands at work (next: run the check its plan names, then fy task stage F12 built).',
    );
    expect(mergedLine(task('F12', { work: { kind: 'act', stage: 'work' } }), [7, 8])).toBe(
      'PR #7, #8 of &F12 merged; it stands at work (next: fy task stage F12 done).',
    );
    expect(endedLine(f12)).toBe(
      '&F12 is built and merged, and its plan asks for no proof (next: fy task stage F12 done).',
    );
    expect(toldLine(f12)).toBe('The owner has the result of &F12 (next: fy task stage F12 done).');
    expect(begunLine(f12)).toBe('&F12 has your first change and nobody is on it (next: fy task claim F12).');
    expect(helperDoneLine(f12, 'brisa')).toBe('brisa says &F12 is done (next: fy task stage F12 done).');
    const open = { ...f12, links: { ...f12.links, prs: [{ state: 'open' }] } } as unknown as Task;
    expect(helperDoneLine(open, 'brisa')).toContain('is done, and its pull request is still open (next:');
    expect(helperUnderLine(f12, 'brisa')).toStartWith('brisa started for &F12 with no task of its own. ');
    expect(helperUnderLine(f12, 'brisa')).toContain('fy task triage F12');
    const held = '&F12 is not triaged yet.';
    expect(helperOnLine(f12, 'brisa', { kind: 'untriaged', sentence: held } as never)).toBe(
      'brisa started on &F12. &F12 is not triaged yet.',
    );
    expect(helperOnLine(f12, 'brisa', { kind: 'waits', sentence: held } as never)).toBe(
      'brisa started on &F12, which stays in Triage while it waits for another task (next, once that is finished: fy task stage F12 work).',
    );
    expect(staysLine(f12, { why: 'it is parked', next: 'fy task stage F12 done' })).toBe(
      '&F12 is still open after your done: it is parked (next: fy task stage F12 done).',
    );
    expect(waitsLine(f12, 'no yes')).toBe('&F12 waits: no yes.');
    expect(waitsLine(f12, 'no room. You are told.')).toBe('&F12 waits: no room. You are told.');
    expect(beganLine(f12, 'brisa')).toBe('brisa has started on &F12: it waits no longer.');
    expect(newsWords(['a.', 'b.'])).toBe('Since your last turn: a. b.');
  });
});
