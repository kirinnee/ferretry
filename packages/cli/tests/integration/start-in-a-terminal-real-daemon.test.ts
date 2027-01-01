import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FY_COMMAND } from './support/real-daemon.ts';
import { ASKER, topLevelWorld, WHY } from './support/top-level-world.ts';

/**
 * A START TYPED IN A TERMINAL IS THE START OF WHOEVER HOLDS THAT TERMINAL (docs/pack-mode.md), through the real `fy`, a real daemon and real
 * terminals. The name is read from the shell the daemon opened; the other rows hand it to `fy` as that shell does.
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
  return `${ASKER.id}/${String(found?.id)}`;
};
type Row = Awaited<ReturnType<typeof fleet>>[number] & { readonly birth?: string };
/** `fy` as a shell with no ferret in it runs it, in the terminal of this name; what it said, and what is new in the fleet. */
const typed = async (terminal: string | undefined, ...args: string[]) => {
  const before = new Set((await fleet()).map(row => row.id));
  // A folder of its own: a ferret starts nothing in the home of the daemon.
  const yard = join(world.daemon.home, '..', 'yard');
  await mkdir(yard, { recursive: true });
  const env: Record<string, string> = terminal === undefined ? {} : { FY_TERMINAL: terminal };
  const ran = await world.daemon.run('owner', [...FY_COMMAND, ...args], yard, env);
  const fresh = ((await fleet()) as Row[]).filter(row => !before.has(row.id));
  return { code: ran.code, said: ran.err + ran.out, fresh };
};
const START = ['start', '--detach', '--runtime', 'ra', 'Rake the leaves.'];

it('a terminal a ferret opened holds its own name, and a start there is that ferret’s helper, said in one line', async () => {
  const opened = await world.daemon.fy(ASKER.id, ['terminal', 'open', 'shed']);
  expect(opened.code, opened.err).toBe(0);
  const shed = await nameOf('shed');
  await world.daemon.fy(ASKER.id, ['terminal', 'send', 'shed', 'echo "its name: $FY_TERMINAL."', '-k', 'enter']);
  const shown = await world.daemon.fy(ASKER.id, ['terminal', 'wait', 'shed', '--text', `its name: ${shed}.`]);
  expect(shown.code, shown.err + shown.out).toBe(0);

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
  const { code, said, fresh } = await typed(`${ASKER.id}/ffffffffffff`, ...START);
  expect(code).not.toBe(0);
  expect(said).toContain('Open a new terminal');
  expect(fresh).toEqual([]);
});
