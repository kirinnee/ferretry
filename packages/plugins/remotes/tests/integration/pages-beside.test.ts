import { expect, test } from 'bun:test';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ALL, pagesWorld, stoppedWithAPage } from '../support/pages-world.ts';
import { FERRET, realCommandWorker } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

const pages = pagesWorld();
const { world, root, began, folders, opened, seen } = pages;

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

test.skipIf(process.platform !== 'linux')(
  'stopped with a page that does not close, and started again never: nothing of it is left',
  async () => await stoppedWithAPage(pages, 'never'),
);
