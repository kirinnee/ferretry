/** NOTHING LEFT TO PROVE: said of a built task only where everything is merged into its branch, somebody looked, and no proof is to come; the task stays as it is. */
import { describe, expect, it } from 'bun:test';
import { type PrLink, type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import type { ReviewStanding } from '../../../daemon/lib/work/review-gate.ts';
import { WorkEnds, type WorkEndsPorts } from '../../../daemon/lib/work/work-ends.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const PLAN = '## Goal\n\nShip it.\n\n## Done when\n\n- G1: it is there';
const pr = (over: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'merged',
  draft: false,
  checks: 'passing',
  mergedAt: NOW,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
  baseRefName: 'main',
  intoDefault: true,
  ...over,
});
interface Over {
  readonly work?: Partial<WorkBlock>;
  readonly prs?: readonly PrLink[];
  readonly by?: Record<string, unknown>;
  readonly task?: Partial<Task>;
  readonly plan?: string;
}
const built = ({ work = {}, prs = [pr()], by = { kind: 'daemon' }, task = {}, plan = PLAN }: Over = {}): Task => {
  const base = workTask({
    kind: 'make',
    stage: 'built',
    triage: triage(),
    milestones: { builtAt: NOW },
    spec: workSpecOf({ version: 1, markdown: plan }),
    ...work,
  });
  const staged = {
    seq: 90,
    at: NOW,
    actor: by,
    type: 'staged',
    from: 'work',
    to: 'built',
    reason: null,
    lane: 'built',
  };
  return {
    ...base,
    links: { ...base.links, prs: [...prs] },
    history: [...base.history, staged],
    ...task,
  } as unknown as Task;
};

const steppedBack = (): Task => {
  const task = built();
  return {
    ...task,
    history: task.history.map(each => (each.type === 'staged' ? { ...each, from: 'done' } : each)),
  } as Task;
};

const world = (
  task: Task,
  given: Partial<WorkEndsPorts> & { readonly standing?: never; readonly is?: ReviewStanding } = {},
) => {
  const state = { task };
  const said: string[] = [];
  const over: [string, number][] = [];
  const { is = { kind: 'no-loop' }, ...ports } = given;
  const ends = new WorkEnds({
    tasks: async () => [state.task],
    get: async () => state.task,
    standing: async () => is,
    waiting: async () => [],
    asked: async () => new Set(),
    over: async (task, round) => void over.push([task.id, round]),
    warn: message => void said.push(message),
    ...ports,
  } as WorkEndsPorts);
  return { ends, state, said, over, told: () => over.length };
};

describe('a built task with nothing left to prove', () => {
  it('is told once, when everything is merged into its branch, and stays built', async () => {
    const w = world(built());
    await w.ends.tick();
    await w.ends.tick();
    expect(w.over).toEqual([[built().id, 90]]);
    expect(w.state.task.work.stage).toBe('built');
  });

  it.each<[string, ReviewStanding, number]>([
    ['its rounds passed', { kind: 'passed', specVersion: 1 }, 1],
    ['Loops is off', { kind: 'off' }, 1],
    ['the merge built it', { kind: 'merge-built', merged: true }, 1],
    ['nobody looked', { kind: 'none' }, 0],
    ['whether somebody looked cannot be read', { kind: 'unreadable' }, 0],
  ])('or not: %s', async (_name, is, times) => {
    const w = world(built(), { is });
    await w.ends.tick();
    expect(w.told()).toBe(times);
  });
});

describe('nothing is said', () => {
  it.each<[string, Task]>([
    ['with checks that were red at the merge', built({ prs: [pr({ checks: 'failing' })] })],
    ['with nothing merged: the change may not even be committed', built({ prs: [] })],
    [
      'with a pull request still open',
      built({ prs: [pr(), pr({ number: 2, url: 'u2', state: 'open', mergedAt: null, mergeSha: null })] }),
    ],
    ['with a merge into another branch', built({ prs: [pr({ baseRefName: 'feat/x', intoDefault: false })] })],
    [
      'with a merge into a branch nobody named',
      built({ prs: [pr({ baseRefName: undefined, intoDefault: undefined } as never)] }),
    ],
    ['with a proof to come', built({ plan: `${PLAN}\n\n## Proven check\n\nWatch &F9 for a week` })],
    ['while a proof runs', built({ work: { proof: { since: NOW } as never } })],
    ['where a person put it there', built({ by: { kind: 'owner' } })],
    ['stepped back from done, by whoever it was', steppedBack()],
    ['held for the owner', built({ work: { ownerHold: { by: 'rounds' } as never } })],
    ['a quick task: its ferret’s done ends it', built({ work: { triage: { ...triage(), quick: true } as never } })],
    ['another kind', built({ work: { kind: 'act' } })],
    ['dropped', built({ task: { dropped: { at: NOW } as never } })],
    [
      'about sign-in',
      built({
        task: { title: 'Change how people sign in', ask: { text: 'change the login and the password reset' } as never },
      }),
    ],
  ])('%s', async (_name, task) => {
    const w = world(task);
    await w.ends.tick();
    expect([w.told(), w.said]).toEqual([0, []]);
  });

  it('or it is told, with one of two pull requests closed without a merge: that one is let go', async () => {
    const closed = pr({
      number: 2,
      url: 'https://github.com/o/r/pull/2',
      state: 'closed',
      mergedAt: null,
      mergeSha: null,
    });
    const w = world(built({ prs: [pr(), closed] }));
    await w.ends.tick();
    expect(w.told()).toBe(1);
    const never = world(built({ prs: [closed] }));
    await never.ends.tick();
    expect(never.told()).toBe(0);
  });

  it('by the pull requests of the plan that stands: one of an older plan neither counts nor holds it', async () => {
    const second = { spec: workSpecOf({ version: 2, markdown: PLAN }) };
    const old = world(built({ work: second, prs: [pr({ specVersion: 1 })] }));
    await old.ends.tick();
    expect(old.told()).toBe(0);
    const left = pr({
      number: 2,
      url: 'https://github.com/o/r/pull/2',
      state: 'open',
      mergedAt: null,
      mergeSha: null,
      specVersion: 1,
    });
    const now = world(built({ work: second, prs: [left, pr({ specVersion: 2 })] }));
    await now.ends.tick();
    expect(now.told()).toBe(1);
  });

  it('and is read again only once it changed', async () => {
    let reads = 0;
    const w = world(built({ plan: `${PLAN}\n\n## Proven check\n\nWatch it` }), {
      get: async () => {
        reads += 1;
        return w.state.task;
      },
    });
    await w.ends.tick();
    await w.ends.tick();
    expect(reads).toBe(1);
    w.state.task = built({ prs: [pr({ polledAt: '2026-11-07T09:00:00.000Z' })] });
    await w.ends.tick();
    expect(w.told()).toBe(1);
  });

  it('while an item about it wants an answer, and goes on once it has one', async () => {
    let open = true;
    const w = world(built(), { asked: async () => new Set(open ? [built().id] : []) });
    await w.ends.tick();
    expect(w.told()).toBe(0);
    open = false;
    await w.ends.tick();
    expect(w.told()).toBe(1);
  });

  it('and the open questions are read once for all that wait, and never where none gets that far', async () => {
    let reads = 0;
    const ids = Array.from({ length: 300 }, (_, at) => `F${String(1000 + at)}` as TaskId);
    const asked = async () => {
      reads += 1;
      return new Set<TaskId>(ids);
    };
    const many = new Map(ids.map(id => [id, built({ task: { id } })]));
    const written: string[] = [];
    const ports = { tasks: async () => [...many.values()], get: async (id: TaskId) => many.get(id), asked };
    await world(built(), { ...ports, over: async task => void written.push(task.id) }).ends.tick();
    expect([reads, written.length]).toEqual([1, 0]);
    await world(built({ prs: [] }), { asked }).ends.tick();
    expect(reads).toBe(1);
  });

  it('every one of them, where the open questions cannot be read', async () => {
    const w = world(built(), {
      asked: async () => {
        throw new Error('locked');
      },
    });
    await w.ends.tick();
    expect(w.told()).toBe(0);
    expect(w.said[0]).toContain('locked');
  });

  it('while it waits on another task', async () => {
    const w = world(built(), { waiting: async () => [{ ref: { id: 'F2' } }] as never });
    await w.ends.tick();
    expect(w.told()).toBe(0);
  });

  it('when something cannot be read, and the next one is still looked at', async () => {
    const other = built({ task: { id: 'F7' } as never });
    const written: string[] = [];
    const w = world(built(), {
      tasks: async () => [built(), other],
      get: async id => {
        if (id !== other.id) throw new Error('the row is away');
        return other;
      },
      over: async task => void written.push(task.id),
    });
    await w.ends.tick();
    expect(written).toEqual([other.id]);
    expect(w.said).toHaveLength(1);
    const blind = world(built(), {
      tasks: async () => {
        throw new Error('the board is away');
      },
    });
    await blind.ends.tick();
    expect(blind.said[0]).toContain('the board is away');
  });
});
