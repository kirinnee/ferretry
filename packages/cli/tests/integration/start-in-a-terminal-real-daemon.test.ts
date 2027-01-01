import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FY_COMMAND } from './support/real-daemon.ts';
import { ASKER, topLevelWorld, WHY } from './support/top-level-world.ts';

/**
 * A START TYPED IN A TERMINAL IS THE START OF WHOEVER HOLDS THAT TERMINAL (docs/pack-mode.md), through the real `fy`, a real daemon and real
 * terminals. The name is read from the shell the daemon opened; the other rows hand it to `fy` as that shell does. A job's rows run `fy` in the job.
 */
setDefaultTimeout(240_000);

// The terminals outlive their daemon, as they should: ended here, before the daemon and its home go (this hook stands before the world's own).
afterAll(async () => {
  const { home, run } = world.daemon;
  await run('owner', ['tmux', '-S', join(home, 'state/terminals/tmux.sock'), 'kill-server'], home);
});
const world = topLevelWorld();
const { fleet, open } = world;
const terminalsOf = `/v1/ferrets/${ASKER.id}/terminals`;
const control = async (action: 'takeover' | 'handback' | 'handover', key: string): Promise<void> => {
  const done = await world.daemon.call('POST', `/v1/ferrets/${ASKER.id}/surfaces/terminals/control`, { action, key });
  expect(done.status, done.text).toBe(200);
};
const nameOf = async (terminal: string): Promise<string> => {
  const { terminals } = JSON.parse((await world.daemon.call('GET', terminalsOf)).text) as {
    terminals: { id: string; name?: string }[];
  };
  const found = terminals.find(each => each.name === terminal);
  expect(found, `a terminal named ${terminal}`).toBeDefined();
  return `${ferretry}/${ASKER.id}/${String(found?.id)}`;
};
/** The id every name here begins with, read from the first shell. */
let ferretry = '';
/** A folder of its own: a ferret starts nothing in the home of the daemon. */
const yardOf = async (): Promise<string> => {
  const yard = join(world.daemon.home, '..', 'yard');
  await mkdir(yard, { recursive: true });
  return yard;
};
type Row = Awaited<ReturnType<typeof fleet>>[number] & { readonly birth?: string };
/** `fy` as a shell with no ferret in it runs it, in the terminal of this name; what it said, and what is new in the fleet. */
const typed = async (terminal: string | undefined, ...args: string[]) => {
  const env: Record<string, string> = terminal === undefined ? {} : { FY_TERMINAL: terminal };
  return await seen(async () => await world.daemon.run('owner', [...FY_COMMAND, ...args], await yardOf(), env));
};
const seen = async (act: () => ReturnType<typeof world.daemon.run>) => {
  const before = new Set((await fleet()).map(row => row.id));
  const ran = await act();
  const fresh = ((await fleet()) as Row[]).filter(row => !before.has(row.id));
  return { code: ran.code, said: ran.err + ran.out, fresh };
};
/** A command line that runs `fy` outside the folder of the daemon. */
const lineOf = async (line: string): Promise<string> =>
  `cd '${await yardOf()}' && FY_HOME='${world.daemon.home}' ${FY_COMMAND.map(word => `'${word}'`).join(' ')} ${line}`;
/** `fy` in a job this one starts, as its command line; the job's own exit and words. */
const inJob = async (who: string, name: string, line: string) => {
  const command = await lineOf(line);
  const whose = who === 'owner' ? ['--session', ASKER.id] : [];
  return await seen(async () => await world.daemon.fy(who, ['job', 'run', ...whose, '--name', name, '--', command]));
};
const START = ['start', '--detach', '--runtime', 'ra', 'Rake the leaves.'];

it('a terminal a ferret opened holds its own name, and a start there is that ferret’s helper, said in one line', async () => {
  const opened = await world.daemon.fy(ASKER.id, ['terminal', 'open', 'shed']);
  expect(opened.code, opened.err).toBe(0);
  // Written to a file, for a name is longer than a narrow screen's line.
  const file = join(await yardOf(), 'name.txt');
  const line = `echo "$FY_TERMINAL" > '${file}'`;
  await world.daemon.fy(ASKER.id, ['terminal', 'send', 'shed', line, '-k', 'enter']);
  let held = '';
  for (let look = 0; held === '' && look < 200; look += 1) {
    await Bun.sleep(100);
    held = (await readFile(file, 'utf8').catch(() => '')).trim();
  }
  ferretry = held.split('/')[0] ?? '';
  expect(ferretry).toStartWith('fy_daemon_');
  const shed = await nameOf('shed');
  expect(held).toBe(shed);

  const { code, said, fresh } = await typed(shed, ...START);
  expect(code, said).toBe(0);
  expect(fresh.map(row => [row.parent, row.birth])).toEqual([[ASKER.id, 'agent']]);
  expect(said.split('what starts here is')).toHaveLength(2);
});

it('a top-level start there starts nothing, asks nobody and says who can ask', async () => {
  const { code, said, fresh } = await typed(
    await nameOf('shed'),
    'new',
    '--top-level',
    '--runtime',
    'ra',
    ...WHY,
    'Rake it.',
  );
  expect(code, said).toBe(1);
  expect(said).toContain('a top-level ferret needs the owner');
  expect(fresh).toEqual([]);
  expect(await open(ASKER.id)).toHaveLength(0);
});

it('a person who took it over starts their own, until they hand it back', async () => {
  const shed = await nameOf('shed');
  await control('takeover', 'shed');
  expect((await typed(shed, ...START)).fresh.map(row => row.parent)).toEqual([undefined]);
  await control('handback', 'shed');
  expect((await typed(shed, ...START)).fresh.map(row => row.parent)).toEqual([ASKER.id]);
});

it('a person’s own terminal and a shell with no name start their own; one they handed over is the ferret’s, also after it is gone', async () => {
  const made = await world.daemon.fy('owner', ['terminal', 'open', '--session', ASKER.id, 'lawn']);
  expect(made.code, made.err).toBe(0);
  const lawn = await nameOf('lawn');
  expect((await typed(lawn, ...START)).fresh.map(row => [row.parent, row.birth])).toEqual([[undefined, 'person']]);
  expect((await typed(undefined, ...START)).fresh.map(row => row.parent)).toEqual([undefined]);
  await control('handover', 'lawn');
  expect((await typed(lawn, ...START)).fresh.map(row => row.parent)).toEqual([ASKER.id]);
  await world.daemon.fy('owner', ['terminal', 'close', '--session', ASKER.id, 'lawn']);
  expect((await typed(lawn, ...START)).fresh.map(row => row.parent)).toEqual([ASKER.id]);
});

it('a name nobody knows starts nothing and says to open a new terminal', async () => {
  const { code, said, fresh } = await typed(`${ferretry}/${ASKER.id}/ffffffffffff`, ...START);
  expect(code).not.toBe(0);
  expect(said).toContain('Open a new terminal');
  expect(fresh).toEqual([]);
});

it('a name another Ferretry gave is no name here: a person steers this one from a terminal of that one', async () => {
  const { code, said, fresh } = await typed(`fy_daemon_another/${ASKER.id}/ffffffffffff`, ...START);
  expect(code, said).toBe(0);
  expect(fresh.map(row => [row.parent, row.birth])).toEqual([[undefined, 'person']]);
});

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
