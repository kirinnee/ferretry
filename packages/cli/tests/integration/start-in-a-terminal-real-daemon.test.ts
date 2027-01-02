import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FY_COMMAND } from './support/real-daemon.ts';
import { terminalStartWorld } from './support/terminal-start-world.ts';
import { ASKER, WHY } from './support/top-level-world.ts';

/**
 * A START TYPED IN A TERMINAL IS THE START OF WHOEVER HOLDS THAT TERMINAL (docs/pack-mode.md), through the real `fy`, a real daemon and real
 * terminals. The name is read from the shell the daemon opened; the other rows hand it to `fy` as that shell does. A job and a command have a file
 * of their own (`start-in-a-command-real-daemon.test.ts`).
 */
setDefaultTimeout(240_000);

const { world, yardOf, typed, lineOf } = terminalStartWorld();
const { open } = world;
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

it('what Ferretry runs or opens for a command typed there is the ferret’s too: a secret’s command, a job, one more terminal', async () => {
  const shed = await nameOf('shed');
  const set = [...FY_COMMAND, 'secret', 'set', 'RAKE'];
  expect((await world.daemon.run('owner', set, await yardOf(), {}, 'made-up-value')).code).toBe(0);
  const line = await lineOf("start --detach --runtime ra 'Rake the leaves.'");
  const secret = await typed(shed, 'secret', 'use', '--with', 'RAKE', '--', 'sh', '-c', line);
  expect(
    secret.fresh.map(row => row.parent),
    secret.said,
  ).toEqual([ASKER.id]);
  const job = await typed(shed, 'job', 'run', '--session', ASKER.id, '--name', 'rake', '--', line);
  expect(
    job.fresh.map(row => row.parent),
    job.said,
  ).toEqual([ASKER.id]);
  const opened = await typed(shed, 'terminal', 'open', '--session', ASKER.id, 'attic');
  expect(opened.code, opened.said).toBe(0);
  expect((await typed(await nameOf('attic'), ...START)).fresh.map(row => row.parent)).toEqual([ASKER.id]);
  // Nothing typed there reaches a person's terminal that was not handed over.
  await world.daemon.fy('owner', ['terminal', 'open', '--session', ASKER.id, 'porch']);
  const sent = await typed(shed, 'terminal', 'send', '--session', ASKER.id, 'porch', 'ls', '-k', 'enter');
  expect(sent.code, sent.said).not.toBe(0);
  expect(sent.said).toContain('a person');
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
