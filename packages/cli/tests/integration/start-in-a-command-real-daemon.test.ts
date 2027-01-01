import { expect, it, setDefaultTimeout } from 'bun:test';
import { FY_COMMAND } from './support/real-daemon.ts';
import { terminalStartWorld } from './support/terminal-start-world.ts';
import { ASKER } from './support/top-level-world.ts';

/**
 * A START IN A COMMAND FERRETRY RUNS IS THE START OF WHOEVER IT RUNS FOR (docs/pack-mode.md), through the real `fy` and a real daemon: a job's rows
 * run `fy` in the job, the Vault's run it in the command. A terminal has a file of its own (`start-in-a-terminal-real-daemon.test.ts`).
 */
setDefaultTimeout(240_000);

const { world, yardOf, seen, lineOf } = terminalStartWorld();
/** `fy` in a job this one starts, as its command line; the job's own exit and words. */
const inJob = async (who: string, name: string, line: string) => {
  const command = await lineOf(line);
  const whose = who === 'owner' ? ['--session', ASKER.id] : [];
  return await seen(async () => await world.daemon.fy(who, ['job', 'run', ...whose, '--name', name, '--', command]));
};
const START_LINE = "start --detach --runtime ra 'Rake the leaves.'";

it('a start in a job is of whoever started the job: a ferret’s helper, a person’s own', async () => {
  const its = await inJob(ASKER.id, 'rake', START_LINE);
  expect(its.code, its.said).toBe(0);
  expect(its.said).toContain('This job is');
  expect(its.fresh.map(row => [row.parent, row.birth])).toEqual([[ASKER.id, 'agent']]);
  const top = await inJob(ASKER.id, 'rake-top', "new --top-level --runtime ra --why 'Its own work.' 'Rake it.'");
  expect(top.code, top.said).not.toBe(0);
  expect(top.said).toContain('a top-level ferret needs the owner');
  expect(top.fresh).toEqual([]);
  const mine = await inJob('owner', 'mow', START_LINE);
  expect(mine.code, mine.said).toBe(0);
  expect(mine.fresh.map(row => [row.parent, row.birth])).toEqual([[undefined, 'person']]);
});

it('a start in a command the Vault runs for a ferret is that ferret’s too, and a person’s is theirs', async () => {
  const set = await world.daemon.run(
    'owner',
    [...FY_COMMAND, 'secret', 'set', 'RAKE'],
    await yardOf(),
    {},
    'made-up-value',
  );
  expect(set.code, set.err).toBe(0);
  const command = ['secret', 'use', '--with', 'RAKE', '--', 'sh', '-c', await lineOf(START_LINE)];
  const its = await seen(async () => await world.daemon.fy(ASKER.id, command));
  expect(its.code, its.said).toBe(0);
  expect(its.fresh.map(row => [row.parent, row.birth])).toEqual([[ASKER.id, 'agent']]);
  const mine = await seen(async () => await world.daemon.fy('owner', command));
  expect(mine.fresh.map(row => [row.parent, row.birth])).toEqual([[undefined, 'person']]);
});
