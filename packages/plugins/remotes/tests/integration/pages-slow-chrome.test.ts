import { expect, test } from 'bun:test';
import { ALL, pagesWorld, REAL_PROGRAM } from '../support/pages-world.ts';
import { FERRET } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

const { world, began, opened } = pagesWorld(REAL_PROGRAM);

/** The one row here over a real Chrome: how much it draws, and how large, no stand-in knows. The rules themselves are `pages-slow-link.test.ts`. */
test('a page that moves, looked at over 40 KB a second: what is typed in a terminal beside it comes soon', async () => {
  await began();
  await world().allow(FERRET, 60, undefined, ALL);
  const browser = await opened();
  let shown = '';
  const spec = { id: 'term000000000001', ferret: FERRET, cols: 80, rows: 24 };
  const terminal = world().commands.terminal(
    world().worker,
    spec,
    {
      output: (_fd, bytes) => {
        shown += Buffer.from(bytes).toString();
      },
    },
    () => true,
  );
  await until('the shell says something', () => shown !== '');
  const pageId = (await browser.ask('newPage', { url: new URL('/moving', browser.site).href }))?.result?.actedPageId;
  await browser.ask('startScreencast', { pageId, width: 900, height: 700 });
  const pictures = (): number => browser.lines.filter(line => line.type === 'screencast-frame').length;
  await until('it moves', () => pictures() > 3);

  world().line.bytesPerSecond = 40_000;
  await Bun.sleep(4_000);
  const before = pictures();
  const took: number[] = [];
  for (let at = 0; at < 4; at += 1) {
    const from = performance.now();
    terminal.write(new TextEncoder().encode(`word${at}`));
    await until('the typed word', () => shown.includes(`word${at}`), 60_000);
    took.push(performance.now() - from);
  }
  // The first may still wait behind what went while the line was quick. With much on its way each of them takes close to three seconds.
  expect(Math.max(...took.slice(-2))).toBeLessThan(2_000);
  await until('the picture still comes', () => pictures() > before);
  expect(browser.ended()).toBeUndefined();
  world().line.bytesPerSecond = Number.POSITIVE_INFINITY;
});
