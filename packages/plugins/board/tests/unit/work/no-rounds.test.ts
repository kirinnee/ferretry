import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { whyNoRounds } from '../../../daemon/lib/work/no-rounds.ts';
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
const SPLIT = workSpecOf({ version: 1, markdown: '## Goal\n\nsaid\n\n## Plans\n\n- one\n- two\n' });
const child = (stage: WorkBlock['stage'], over: Partial<Task> = {}): Task =>
  workTask({ stage }, { id: 'F2' as never, ...over });

const ask = async (over: {
  task?: Task | undefined;
  children?: readonly Task[];
  change?: RealChange;
  oneRuntime?: () => Promise<boolean | undefined>;
}) =>
  await whyNoRounds({
    get: async () => ('task' in over ? over.task : workTask({ spec: SPLIT }, { id: 'F1' as never })),
    childrenOf: async () => over.children ?? [],
    change: async () => over.change ?? read(),
    oneRuntime: over.oneRuntime ?? (async () => false),
    nowMs: () => 0,
  })('F1' as never);

describe('why no review can run for a task', () => {
  it('should say each of the three reasons when it is known', async () => {
    should(await ask({ change: { kind: 'unread', lacks: 'git', why: 'no git' } })).equal('no-git');
    should(await ask({ oneRuntime: async () => true })).equal('one-runtime');
    should(await ask({ children: [child('built'), child('done')] })).equal('empty-part');
  });

  it('should never guess: what cannot be read leaves rounds possible', async () => {
    should(await ask({ task: undefined })).be.undefined();
    should(await ask({ change: { kind: 'later', why: 'git took too long' } })).be.undefined();
    should(await ask({ change: { kind: 'unread', lacks: 'log', why: 'no log' } })).be.undefined();
    should(await ask({ oneRuntime: async () => undefined })).be.undefined();
    should(
      await ask({
        oneRuntime: async () => {
          throw new Error('Runtimes is off');
        },
      }),
    ).be.undefined();
  });

  it('should call a part empty only when the plan was split, every part is finished and nothing of its own is there', async () => {
    const done = [child('built')];
    should(await ask({ children: [] })).be.undefined();
    should(await ask({ children: [child('built'), child('work')] })).be.undefined();
    should(await ask({ children: [child('built', { dropped: { at: 'x' } as never })] })).be.undefined();
    should(await ask({ children: done, change: read({ commits: [SHA] }) })).be.undefined();
    should(await ask({ children: done, change: read({ uncommitted: ['src/a.ts'] }) })).be.undefined();
    should(await ask({ children: done, task: workTask({}, { id: 'F1' as never }) })).be.undefined();
    // A commit linked to a finished part, in a folder they share, is that part's own work.
    const linked = child('built');
    const theirs = { ...linked, links: { ...linked.links, commits: [SHA.slice(0, 12)] } };
    should(await ask({ children: [theirs], change: read({ commits: [SHA] }) })).equal('empty-part');
  });

  it('should ask once for a refusal, and again a few seconds later', async () => {
    let now = 0;
    let asked = 0;
    const why = whyNoRounds({
      get: async () => workTask({}, { id: 'F1' as never }),
      childrenOf: async () => [],
      change: async () => {
        asked += 1;
        return read();
      },
      oneRuntime: async () => true,
      nowMs: () => now,
    });
    await why('F1' as never);
    await why('F1' as never);
    should(asked).equal(1);
    now = 5_000;
    should(await why('F1' as never)).equal('one-runtime');
    should(asked).equal(2);
  });
});

describe('words about a change', () => {
  it('should count and name, the first few of a long list', () => {
    should([plural(1, 'line'), plural(2, 'line')]).deepEqual(['1 line', '2 lines']);
    should(named(['a', 'b'])).equal('a, b');
    should(named(Array.from({ length: 10 }, (_, at) => String(at)))).equal('0, 1, 2, 3, 4, 5, 6, 7 and 2 more');
  });
});
