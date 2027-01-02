import { test } from 'bun:test';
import { pagesWorld, stoppedWithAPage } from '../support/pages-world.ts';

const pages = pagesWorld();

/** Its two sisters are in `pages-stopped.test.ts`: each waits out the time of a hard end, and a file has 30 seconds. */
test.skipIf(process.platform !== 'linux')(
  'stopped with a page that does not close, and started again while it still goes: nothing of the old one is left, and a new page stands',
  async () => await stoppedWithAPage(pages, 'while it still goes'),
);
