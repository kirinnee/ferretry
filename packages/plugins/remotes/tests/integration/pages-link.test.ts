import { expect, test } from 'bun:test';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { namedInProcesses, temporaryOf } from '../../agent/drivers/browser/page-system.ts';
import { ALL, pagesWorld } from '../support/pages-world.ts';
import { FERRET, realCommandWorker } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

const OTHER = 'mother12-0022ccdd';
const { world, root, began, pagesAre, folders, open, opened, seen, gone } = pagesWorld();

test('one browser for a yes that covers pages, in a folder of its own, and it goes with the yes', async () => {
  await began();
  // Nobody without a yes, with one for commands, or with another ferret's.
  expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('Ask anew') });
  expect((await world().allow(FERRET, 60, undefined, ['run', 'terminal'])).kind).toBe('ok');
  expect(await open()).toEqual({ ok: false, sentence: 'The yes for this ferret does not cover web pages. Ask anew.' });
  await world().allow(FERRET, 60, undefined, ALL);
  expect(await open(OTHER)).toEqual({ ok: false, sentence: expect.stringContaining('Ask anew') });
  expect(await open(FERRET, () => false)).toEqual({ ok: false, sentence: 'Nothing allows pages there any more.' });
  expect(folders()).toEqual([]);

  await world().allow(OTHER, 60, undefined, ALL);
  const mine = await opened();
  expect(await seen(mine, '/in')).toContain('hello');
  expect(await seen(mine)).toContain('you are who=guest');
  const [own = ''] = folders();
  expect(statSync(own).mode & 0o777).toBe(0o700);
  expect(statSync(temporaryOf(own)).mode & 0o777).toBe(0o700);
  expect(namedInProcesses(own)).toBe(true);
  expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('runs there already') });

  // Another yes has another browser: no sign-in is shared. Nothing of either stands in the user's own home (`.bun` is what runs this test).
  const theirs = await opened(OTHER);
  expect(await seen(theirs)).toContain('you are nobody');
  expect(folders()).toHaveLength(2);
  expect(readdirSync(world().home).filter(name => !['worker', '.bun'].includes(name))).toEqual([]);

  // A second yes while it stands: the same browser, the same sign-in.
  await world().allow(FERRET, 30, undefined, ALL);
  expect(await seen(mine)).toContain('you are who=guest');
  theirs.process.close();
  await theirs.end();
  expect(folders()).toEqual([own]);

  // A yes that covers less closes it, and so does its end.
  await world().allow(FERRET, 60, undefined, ['run']);
  await gone(own);
  await world().allow(FERRET, 60, undefined, ALL);
  const again = await opened();
  const [second = ''] = folders();
  world().commands.over(world().worker, FERRET);
  expect((await again.end()).linkLost).toBeUndefined();
  await gone(second);
});

test('a second worker of the same user starts and ends: the page of the first stands, and its folder too', async () => {
  await began();
  await world().allow(FERRET, 60, undefined, ALL);
  const browser = await opened();
  expect(await seen(browser, '/in')).toContain('hello');
  const mine = folders();
  expect(mine).toHaveLength(1);
  // Chrome would make a folder anew that was taken from under it, so it is asked whether it is the very same one.
  const same = () => folders().map(each => [each, statSync(each).ino, existsSync(join(each, 'home'))]);
  const before = same();
  // Another daemon's: keys of its own, the same place for what it keeps.
  const second = await realCommandWorker({
    env: { FYW_BROWSER_PROGRAM: join(root(), 'fyd-browser-worker'), FYW_STATE: join(root(), 'state') },
  });
  try {
    // It has looked for what was left behind, and has had its own try of a browser.
    await until('the second says page', () => second.commands.workers()[0]?.can.includes('page') ?? false, 60_000);
  } finally {
    await second.stop();
  }
  expect(same()).toEqual(before);
  expect(await seen(browser)).toContain('you are who=guest');
});

test('the link lost, and the worker killed hard: the browser ends there and its folder goes', async () => {
  await began();
  await world().allow(FERRET, 60, undefined, ALL);
  const browser = await opened();
  const [first = ''] = folders();
  for (const socket of [...world().relay.sockets]) socket.close();
  expect((await browser.end()).linkLost).toBe(true);
  await gone(first);

  await pagesAre();
  // The yes is still there for the next link; what it opened is not.
  const next = await opened();
  expect(await seen(next)).toContain('you are nobody');
  const [second = ''] = folders();
  world().child().kill('SIGKILL');
  await gone(second);
});

test('a browser program from before this opens nothing, and the hello says why', async () => {
  writeFileSync(join(root(), 'older'), '#!/bin/sh\necho \'{"type":"ready"}\'\nread -r launch\n', { mode: 0o755 });
  await began('older', 'nopageupdate');
  expect(world().commands.workers()[0]?.can).toEqual(['run', 'terminal', 'nopageupdate']);
});
