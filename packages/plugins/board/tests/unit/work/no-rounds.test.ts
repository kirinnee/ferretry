import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { roundsHere } from '../../../daemon/lib/work/no-rounds.ts';
import { named, plural, type RealChange } from '../../../daemon/lib/work/real-change.ts';
import { workTask } from '../../support/work.ts';

const SHA = 'a'.repeat(40);
const read = (over: Partial<Extract<RealChange, { kind: 'read' }>> = {}): RealChange => ({
  kind: 'read',
  commits: [],
  files: [],
  uncommitted: [],
  others: [],
  ...over,
});
const YES = { via: 'owner', at: '2026-12-01T00:00:00.000Z' } as const;
const SPLIT = {
  ...workSpecOf({ version: 1, markdown: '## Goal\n\nsaid\n\n## Plans\n\n- one\n- two\n' }),
  approved: YES,
};
const WHOLE = { ...workSpecOf({ version: 1, markdown: '## Goal\n\nsaid\n' }), approved: YES };
const child = (stage: WorkBlock['stage'], over: Partial<Task> = {}): Task =>
  workTask({ stage }, { id: 'F2' as never, ...over });

const PARENT = workTask({ spec: SPLIT }, { id: 'F1' as never });
const linkedTo = (task: Task, links: Partial<Task['links']>): Task => ({ ...task, links: { ...task.links, ...links } });

const look = async (over: {
  task?: Task;
  children?: readonly Task[];
  change?: RealChange;
  oneRuntime?: () => Promise<boolean | undefined>;
}) =>
  await roundsHere({
    childrenOf: async () => over.children ?? [],
    change: async () => over.change ?? read(),
    oneRuntime: over.oneRuntime ?? (async () => false),
  })(over.task ?? PARENT);

describe('whether a review can run for a task', () => {
  it('should say each of the three reasons when it is known, with the change it saw in the same look', async () => {
    const noGit = { kind: 'unread', lacks: 'git', why: 'no git' } as const;
    should(await look({ change: noGit })).deepEqual({ kind: 'none', why: 'no-git', change: noGit });
    should(await look({ oneRuntime: async () => true })).deepEqual({
      kind: 'none',
      why: 'one-runtime',
      change: read(),
    });
    should(await look({ children: [child('built'), child('done')] })).have.property('why', 'empty-part');
    should(await look({})).deepEqual({ kind: 'possible' });
    should(await look({ change: { kind: 'unread', lacks: 'log', why: 'no log' } })).deepEqual({ kind: 'possible' });
  });

  it('should say that a task at work without an approved plan has nothing to be reviewed against', async () => {
    const { approved: _yes, ...waiting } = SPLIT;
    for (const task of [workTask({}), workTask({ spec: waiting })])
      should(await look({ task })).deepEqual({ kind: 'none', why: 'no-plan', change: read() });
    should(await look({ task: workTask({ stage: 'built' }) })).deepEqual({ kind: 'possible' });
  });

  it('should never take "not known" for "a review can run", and tell what passes by itself apart', async () => {
    should(await look({ change: { kind: 'later', why: 'git took too long' } })).deepEqual({
      kind: 'unknown',
      why: 'git took too long',
      later: true,
    });
    const down = async (): Promise<boolean> => {
      throw new Error('Runtimes is not up');
    };
    should(await look({ oneRuntime: down })).deepEqual({
      kind: 'unknown',
      why: 'Runtimes is not up',
      later: true,
    });
    should(await look({ oneRuntime: async () => undefined })).containEql({ kind: 'unknown', later: false });
    should(await look({ change: { kind: 'unread', lacks: 'folder', why: 'gone' } })).deepEqual({
      kind: 'unknown',
      why: 'gone',
      later: false,
    });
    const noLog = { kind: 'unread', lacks: 'log', why: 'no log' } as const;
    should(await look({ change: noLog, children: [child('built')] })).containEql({ kind: 'unknown', later: false });
  });

  it('should call a part empty only when the plan was split, every part is finished and nothing of its own is known', async () => {
    const done = [child('built')];
    const possible: Parameters<typeof look>[0][] = [
      { children: [child('built'), child('work')] },
      { children: [child('built', { dropped: { at: 'x' } as never })] },
      { children: done, change: read({ commits: [SHA] }) },
      { children: done, change: read({ uncommitted: ['src/a.ts'] }) },
      { children: done, task: workTask({ spec: WHOLE }, { id: 'F1' as never }) },
      // Work it made in another folder: known by its link alone.
      { children: done, task: linkedTo(PARENT, { commits: ['b'.repeat(12)] }) },
      {
        children: done,
        task: linkedTo(PARENT, { prs: [{ url: 'https://github.com/o/r/pull/1', state: 'open' } as never] }),
      },
    ];
    for (const each of possible) should(await look(each)).deepEqual({ kind: 'possible' });
    // A commit linked to a finished part, in a folder they share, is that part's own work.
    const theirs = linkedTo(child('built'), { commits: [SHA.slice(0, 12)] });
    should(await look({ children: [theirs], change: read({ commits: [SHA] }) })).have.property('why', 'empty-part');
  });
});

describe('words about a change', () => {
  it('should count and name, the first few of a long list', () => {
    should([plural(1, 'line'), plural(2, 'line')]).deepEqual(['1 line', '2 lines']);
    should(named(['a', 'b'])).equal('a, b');
    should(named(Array.from({ length: 10 }, (_, at) => String(at)))).equal('0, 1, 2, 3, 4, 5, 6, 7 and 2 more');
  });
});
