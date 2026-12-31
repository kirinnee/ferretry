/** What the owner is left with about a pull request (`lib/notices/left-words.ts`): it stands on its task, a merge goes to its ferret first, and what is over goes. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { type LeftPorts, leaveOnTasks } from '../../../daemon/lib/notices/left-words.ts';
import type { OwnerItem, OwnerLine } from '../../../daemon/lib/notices/service.ts';
import type { RoadEnd, RoadWord } from '../../../daemon/lib/work/one-road.ts';

const AT = '2026-12-24T10:00:00.000Z';
const line = (n: number, task?: string): OwnerLine =>
  ({
    ...{ n, at: AT, url: `https://github.com/a/green/pull/${String(n)}`, name: `green #${String(n)}` },
    line: `green #${String(n)} is green`,
    ...(task === undefined ? {} : { task: task as TaskId }),
  }) as OwnerLine;

const world = () => {
  const state = { end: 'settled' as RoadEnd, fails: new Set<string>() };
  const handed: RoadWord[] = [];
  const looked: RoadWord[] = [];
  const left: string[][] = [];
  const told: string[][] = [];
  const over: string[][] = [];
  const warned: string[] = [];
  const act = async (name: string, does: () => void): Promise<void> => {
    if (state.fails.has(name)) throw new Error(`${name} is busy`);
    does();
  };
  const ports: LeftPorts = {
    leave: async (...words) => void left.push(words),
    hand: async word => await act('hand', () => void handed.push(word)),
    look: async words => {
      await act('look', () => void looked.push(...words));
      return new Map(words.map(word => [word.key, state.end]));
    },
    /** What stands on the tasks: a merge and one nobody took on each of two, and something else. */
    over: async mine =>
      await act('over', () => {
        const lines = ['green #1 waits for your merge', 'green #1 waits: no ferret took it', 'something else'];
        over.push(['F1', 'F2'].flatMap(task => lines.filter(each => mine(each, task)).map(each => `${task} ${each}`)));
      }),
    tell: async (...words) => await act('tell', () => void told.push(words)),
    warn: message => void warned.push(message),
  };
  const run = async (items: readonly OwnerItem[], isEarly = false): Promise<boolean> =>
    await leaveOnTasks(items, isEarly, ports);
  return { state, handed, looked, left, told, over, warned, run };
};

describe('what is left about a pull request', () => {
  it('should tell a merge to its ferret first, with no start, and leave it on the task at the end', async () => {
    const w = world();
    should(await w.run([{ about: 'merge', lead: 'nova', lines: [line(1, 'F1')] }])).be.true();
    const [word] = w.looked;
    should(word).containDeep({ task: 'F1', ferret: 'nova', startsNobody: true });
    should(word?.key).startWith('pull-notices:merge:https://github.com/a/green/pull/1:');
    should(word?.line).containEql('which is not yours to do');
    should(await word?.leadLine('Nova')).equal(word?.line);
    should(await word?.settled()).be.false();
    await word?.leave();
    should(w.left.map(([task, short, toRead]) => [task, short, toRead])).eql([
      ['F1', 'green #1 waits for your merge', 'green #1 is green'],
    ]);
    should(w.handed).be.empty();
  });

  it('should be asked again while a ferret still has time to act on it', async () => {
    const w = world();
    w.state.end = 'waiting';
    should(await w.run([{ about: 'merge', lead: 'nova', lines: [line(1, 'F1')] }])).be.false();
  });

  it('should put what no ferret took on its task at once: both were told already', async () => {
    const w = world();
    should(await w.run([{ about: 'nobody', lines: [line(1, 'F1'), line(2, 'F2')] }])).be.true();
    should(w.handed.map(word => [word.task, word.forNobody])).eql([
      ['F1', true],
      ['F2', true],
    ]);
    should(await w.handed[0]?.leadLine('Nova')).equal('green #1 is green');
    await w.handed[0]?.leave();
    should(w.left[0]?.[1]).equal('green #1 waits: no ferret took it');
    should(w.looked).be.empty();
  });

  it('should tell one with no task to its ferret, and say in the log that nobody can hear of one without a ferret', async () => {
    const w = world();
    should(
      await w.run([
        { about: 'merge', lead: 'nova', lines: [line(1)] },
        { about: 'merge', lines: [line(2)] },
      ]),
    ).be.true();
    should(w.told.map(([ferret]) => ferret)).eql(['nova']);
    should(w.told[0]?.[2]).startWith('pull-merge-no-task.');
    should(w.warned).eql(['a pull request (green #2) names no task, and no ferret can be told of it']);
  });

  it('should take off what is over, and early after a start only the merges: nobody knows yet what no ferret took', async () => {
    const w = world();
    const items: readonly OwnerItem[] = [{ about: 'nobody', lines: [line(1, 'F1')] }];
    await w.run(items);
    await w.run(items, true);
    should(w.over).eql([
      ['F1 green #1 waits for your merge', 'F2 green #1 waits for your merge', 'F2 green #1 waits: no ferret took it'],
      ['F1 green #1 waits for your merge', 'F2 green #1 waits for your merge'],
    ]);
    // Of two pull requests of one task, the merged one goes while the other still waits.
    await w.run([{ about: 'merge', lead: 'nova', lines: [line(2, 'F1')] }]);
    should(w.over.at(-1)).containEql('F1 green #1 waits for your merge');
  });

  it('should come again when anything of it did not go through, and hold back nothing else', async () => {
    for (const fails of ['hand', 'look', 'over', 'tell']) {
      const w = world();
      w.state.fails.add(fails);
      const went = await w.run([
        { about: 'nobody', lines: [line(1, 'F1')] },
        { about: 'merge', lead: 'nova', lines: [line(2, 'F2'), line(3)] },
      ]);
      should(went).be.false();
      should(w.warned).have.length(1);
      should([w.handed.length, w.looked.length, w.over.length, w.told.length].filter(count => count === 0)).have.length(
        1,
      );
    }
  });
});
