/**
 * THE PAGE STANDS STILL WHILE THE APP CONNECTS (docs/performance.md, "Connected until proved otherwise"). The real signed app, a
 * sandbox daemon and a real Chromium, straight to the daemon and over a slow rendezvous (150 ms each way):
 *
 *   - `away`: the phone's page is put away (out of sight, frozen, its sockets lost) and brought back;
 *   - `reopen`: the phone threw the page out, and the chat's address is opened again;
 *   - `swap`: from one ferret's chat to another and back;
 *   - `dead`: the computer really stops answering while the page is read, and answers again.
 *
 * For each: a message box that never moves, a layout shift of 0, and no word about a connection unless the computer is really gone.
 * Everything is recorded first and judged at the end, so one red case hides no other.
 *
 *   FY_STEADY=all          every case (away 30 s, 5 min, 1 h by a clock put forward; 390 and 1280); left out, the short set
 *   FY_STEADY_ONLY=<text>  only the cases whose name holds the text
 *   FY_STEADY_OUT=<folder> where the film sheets and `steady.jsonl` go
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { CLEAN, type LinkProfile } from '../../../../../scripts/test/shaper/index.ts';
import { chatUrl, padTail } from '../bad-network/chat.ts';
import { pairPhone } from '../bad-network/phone.ts';
import { LEAD_FERRET } from '../bad-network/seed.ts';
import { type World, startWorld } from '../bad-network/world.ts';
import { type Verdict, hide, mark, openEye, seen, show, ticks, verdictOf } from './eye.ts';
import { Film } from './film.ts';

setDefaultTimeout(60 * 60_000);

const ALL = process.env.FY_STEADY === 'all';
const ONLY = process.env.FY_STEADY_ONLY ?? '';
const OUT = process.env.FY_STEADY_OUT ?? join(tmpdir(), `steady-${process.pid}`);
mkdirSync(OUT, { recursive: true });

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const SLOW_RELAY: LinkProfile = { name: 'relay', rttMs: 300, kbps: 1500, loss: 0 };
const WIDTHS = ALL ? ([390, 1280] as const) : ([390] as const);
const WATCH_MS = 14_000;
const MOMENTS = [-1, 60, 200, 500, 1000, 2000, 4000, 6000, 8000, 10_000, 13_000];

interface Case {
  readonly name: string;
  readonly verdict: Verdict;
  /** The computer was really gone: words are wanted, a move is not. */
  readonly gone: boolean;
}
const cases: Case[] = [];

const note = (name: string, verdict: Verdict, gone = false): void => {
  cases.push({ name, verdict, gone });
  appendFileSync(join(OUT, 'steady.jsonl'), `${JSON.stringify({ name, gone, ...verdict })}\n`);
  print(name, verdict);
};
const print = (name: string, v: Verdict): void => {
  console.log(
    `STEADY ${name} | box ${v.boxMoved}px gone ${v.boxGoneMs}ms | head ${v.headMoved}px | last ${v.lastMoved}px | shift ${v.shift} | loaders ${v.loaders} | said ${v.said.length}`,
  );
  for (const each of v.said) console.log(`STEADY   ${name} said ${each.from}-${each.to}ms: ${each.words}`);
};

for (const carrier of ['direct', 'relay'] as const) {
  describe(`the page stands still, ${carrier}`, () => {
    let world: World;
    let context: BrowserContext;
    let marker = '';
    const link = carrier === 'relay' ? SLOW_RELAY : CLEAN;
    const wanted = (name: string): boolean => `${carrier}-${name}`.includes(ONLY);

    const openAt = async (width: number, url: string): Promise<{ page: Page; cdp: CDPSession; film: Film }> => {
      const page = await context.newPage();
      await openEye(page);
      await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
      const cdp = await context.newCDPSession(page);
      const film = new Film(cdp);
      await film.start(width < 600 ? 620 : 400);
      await page.goto(url, { waitUntil: 'commit' });
      return { page, cdp, film };
    };
    const reads = (page: Page): Promise<unknown> =>
      page.waitForFunction(text => (document.body?.innerText ?? '').includes(text), marker, {
        timeout: 90_000,
        polling: 100,
      });
    const finish = async (name: string, page: Page, film: Film, watchMs: number, gone = false): Promise<void> => {
      await page.screenshot({ path: join(OUT, `${name}-end.png`) });
      note(name, verdictOf(await seen(page), watchMs), gone);
      await film.stop();
      const sheet = await context.newPage();
      await film.sheet(
        sheet,
        gone ? [-1, 2000, 6000, 9000, 14_000, 20_000, 26_000, 32_000] : MOMENTS,
        join(OUT, `${name}.jpg`),
      );
      await sheet.close();
      await page.close();
    };

    test('set up', async () => {
      process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
      world = await startWorld({
        seed: 20261231,
        board: false,
        talk: true,
        ...(carrier === 'relay' ? { relay: true, shapeRelay: true } : {}),
      });
      context = (await pairPhone(world)).context;
      marker = (await padTail(world, carrier)).marker;
      // Once over the clean link, so this device holds the chat.
      const { page } = await openAt(390, chatUrl(world));
      await reads(page);
      await sleep(5000);
      await page.close();
      world.setProfile(link);
    });

    const lengths = ALL
      ? ([
          ['30s', 0],
          ['5min', 270_000],
          ['1h', 3_570_000],
        ] as const)
      : ([['30s', 0]] as const);
    for (const width of WIDTHS)
      for (const [length, addMs] of lengths)
        for (const loss of ['reset', 'silent'] as const) {
          const name = `away-${length}-${loss}-${width}`;
          if (!wanted(name)) continue;
          test(name, async () => {
            const { page, cdp, film } = await openAt(width, chatUrl(world));
            await reads(page);
            await sleep(6000);
            await hide(page);
            await sleep(300);
            await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
            world.blackout();
            await sleep(30_000);
            if (loss === 'reset') world.endBlackout();
            else for (const shaper of [world.siteShaper, world.daemonShaper, world.relayShaper]) shaper?.strand();
            await cdp.send('Page.setWebLifecycleState', { state: 'active' });
            const slept = await ticks(page);
            await mark(page);
            film.mark();
            await show(page, addMs);
            await sleep(WATCH_MS);
            // 100 ms ticks: a page that had not slept would have counted 300 of them meanwhile.
            console.log(`STEADY   ${carrier}-${name} ticks when it woke ${slept}`);
            await finish(`${carrier}-${name}`, page, film, WATCH_MS);
          });
        }

    for (const width of WIDTHS) {
      const reopen = `reopen-${width}`;
      if (wanted(reopen))
        test(reopen, async () => {
          const { page, film } = await openAt(width, chatUrl(world));
          film.mark();
          await sleep(WATCH_MS);
          await finish(`${carrier}-${reopen}`, page, film, WATCH_MS);
        });

      const swap = `swap-${width}`;
      if (wanted(swap))
        test(swap, async () => {
          const { page, film } = await openAt(width, chatUrl(world));
          await reads(page);
          await sleep(5000);
          const go = (path: string): Promise<void> =>
            page.evaluate(href => {
              // A plain click on a link of the app is a step of its router (`in-app-links.tsx`), as a press in the list is.
              const link = document.createElement('a');
              link.href = href;
              document.querySelector('.fy-frame')?.append(link);
              link.click();
              link.remove();
            }, path);
          const chat = new URL(chatUrl(world)).pathname;
          await go(`${chat.split('/ferrets/')[0]}/ferrets/${LEAD_FERRET}/chat`);
          await sleep(5000);
          await mark(page);
          film.mark();
          await go(chat);
          await sleep(WATCH_MS);
          await finish(`${carrier}-${swap}`, page, film, WATCH_MS);
        });

      for (const scheme of ALL ? (['light', 'dark'] as const) : (['light'] as const)) {
        const dead = `dead-${width}-${scheme}`;
        if (!wanted(dead)) continue;
        test(dead, async () => {
          const { page, film } = await openAt(width, chatUrl(world));
          await page.emulateMedia({ colorScheme: scheme });
          await reads(page);
          await sleep(5000);
          await mark(page);
          film.mark();
          world.blackout();
          await sleep(20_000);
          await page.screenshot({ path: join(OUT, `${carrier}-${dead}-gone.png`) });
          world.endBlackout();
          await sleep(14_000);
          await finish(`${carrier}-${dead}`, page, film, 34_000, true);
        });
      }
    }

    test('put away', async () => {
      await world?.stop();
    });
  });
}

describe('the verdict', () => {
  afterAll(() => {
    for (const each of cases) print(each.name, each.verdict);
  });
  test('nothing moved, and nobody was told of a connection that came back by itself', () => {
    const faults = cases.flatMap(({ name, verdict, gone }) => [
      ...(verdict.boxMoved > 0 ? [`${name}: the message box moved ${verdict.boxMoved}px`] : []),
      ...(verdict.shift > 0 && !name.includes('reopen') ? [`${name}: layout shift ${verdict.shift}`] : []),
      ...(!gone && verdict.said.length > 0 ? [`${name}: said "${verdict.said[0]?.words}"`] : []),
      ...(gone && verdict.said.length === 0 ? [`${name}: a computer that is gone was never told of`] : []),
    ]);
    expect(cases.length).toBeGreaterThan(0);
    expect(faults).toEqual([]);
  });
});
