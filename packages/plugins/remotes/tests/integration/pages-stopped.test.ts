import { test } from 'bun:test';
import { pagesWorld, stoppedWithAPage } from '../support/pages-world.ts';

const pages = pagesWorld();

test.skipIf(process.platform !== 'linux').each(['never', 'once it is gone'] as const)(
  'stopped with a page that does not close, and started again %s: nothing of the old one is left, and a new page stands',
  async when => await stoppedWithAPage(pages, when),
);
