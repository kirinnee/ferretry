/**
 * THE LIVE EVENT FEED COMES BACK AFTER A NETWORK CUT (&F9008). The real signed app, a sandbox daemon and a real Chromium
 * on the machine's Name page (a quiet page: it sends no request of its own after it loads). Over BOTH carriers — the
 * daemon's own address and a rendezvous (the REAL Durable Object on loopback, `scripts/test/local-relay/index.ts`) — the header
 * must read "Online" again within `LIMIT_MS` of the network returning, and it must STAY "Online" with a live session carrying frames (a header that has not yet noticed the cut says "Online" too, so a streak is what counts).
 *
 *   1. cut and restore, `CUTS` times in a row (default 10): offline for 4 s, then the network back, every repeat asserted;
 *   2. the idle case: the page is left quiet for `FY_RESTORE_IDLE_MS` (default 60 s; the 15-minute run is the same test
 *      with 900000), the link drops once and comes back, and nobody touches the page;
 *   3. the owner's "junie" recipe: four cycles of offline 4 s then online-but-throttled 6 s (1.5 s latency, 20 kB/s), then
 *      the throttle lifted.
 *
 * Why a shortened idle is a fair test: the feed's redial is a timer capped at 15 s and a signal from the browser; nothing
 * in it grows with how long the page was idle. A minute of idle proves the page sent nothing to wake the session; the
 * longer idle only adds the browser slowing a hidden tab's timers, which the page-visible signal covers (unit-tested).
 *
 * Before the fix this page stayed "Offline" for ever at 390 px (nothing dialled the feed again); the numbers are in the
 * pull request. Loopback only, every port the sandbox's own.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { type World, startWorld } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(30 * 60_000);

/** How long after the network returns the header may still say "Offline": a redial under no throttle costs one step. */
const LIMIT_MS = 10_000;
const CUTS = Number(process.env.FY_RESTORE_CUTS ?? 10);
const IDLE_MS = Number(process.env.FY_RESTORE_IDLE_MS ?? 60_000);
/** How long a repeat waits before it counts as "never" (the old build is measured with a shorter cap). */
const CAP_MS = Number(process.env.FY_RESTORE_CAP_MS ?? 30_000);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const OFFLINE = { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } as const;
const THROTTLED = { offline: false, latency: 1500, downloadThroughput: 20_000, uploadThroughput: 20_000 } as const;
const CLEAN = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } as const;

/** What the header says now: the words a person reads, and whether they are on screen. */
const header = (page: Page): Promise<{ words: string; shown: boolean }> =>
  page
    .evaluate(() => {
      const state = document.querySelector<HTMLElement>('.fy-settings-machine__state');
      const box = state?.getBoundingClientRect();
      return {
        words: state?.innerText.trim() ?? 'none',
        shown: box !== undefined && box.width > 0 && box.left >= 0 && box.right <= window.innerWidth,
      };
    })
    .catch((error: unknown) => ({
      words: `unreadable (${String(error instanceof Error ? error.message : error)
        .split('\n')[0]
        ?.slice(0, 120)})`,
      shown: false,
    }));

/** How long "Online" must hold before it counts: a header that has not yet noticed the cut says "Online" too. */
const SETTLE_MS = 2_500;

/** Waits for `words`; resolves the first time they were read. Resolves `undefined` at the cap. */
const waitWords = async (page: Page, words: string, capMs: number): Promise<number | undefined> => {
  const started = performance.now();
  while (performance.now() - started < capMs) {
    if ((await header(page)).words === words) return Math.round(performance.now() - started);
    await sleep(50);
  }
  return undefined;
};

/**
 * How long after `since` the header began to read "Online" and then KEPT reading it for `SETTLE_MS` (the start of that
 * streak, from `since`); `undefined` when it was not settled within `capMs`. A stale "Online" that flips to "Offline" a
 * moment later breaks the streak, so it can never pass for a recovery.
 */
const waitSettledOnline = async (page: Page, since: number, capMs: number): Promise<number | undefined> => {
  let streak: number | undefined;
  while (performance.now() - since < capMs + SETTLE_MS) {
    const now = performance.now();
    if ((await header(page)).words === 'Online') {
      streak ??= now;
      if (now - streak >= SETTLE_MS) return Math.max(0, Math.round(streak - since));
    } else streak = undefined;
    await sleep(50);
  }
  return undefined;
};

/** The sessions the page holds: every WebSocket it opened, whether it has carried a frame, and whether it is still open. */
const watchSessions = (page: Page) => {
  const sockets: { framed: boolean; closed: boolean }[] = [];
  page.on('websocket', socket => {
    const entry = { framed: false, closed: false };
    sockets.push(entry);
    socket.on('framereceived', () => {
      entry.framed = true;
    });
    socket.on('close', () => {
      entry.closed = true;
    });
  });
  return {
    /** Sessions open now that have carried a frame: what the page is really talking over. */
    liveNow: (): number => sockets.filter(entry => entry.framed && !entry.closed).length,
  };
};

for (const carrier of ['direct', 'relayed'] as const) {
  describe(`the live feed after a network cut, ${carrier}`, () => {
    let world: World;
    let page: Page;
    let sessions: ReturnType<typeof watchSessions>;
    let url: string;

    beforeAll(async () => {
      process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
      world = await startWorld({ seed: 20261211, board: false, relay: carrier === 'relayed' });
      const target = await world.pairTarget();
      page = (await world.phone()).page;
      sessions = watchSessions(page);
      // What the page itself says happened to it: a navigation, a crash or a close is not the feed's doing and is named.
      page.on('crash', () => console.log(`PAGE ${carrier} crashed`));
      page.on('close', () => console.log(`PAGE ${carrier} closed`));
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame())
          console.log(
            `PAGE ${carrier} navigated to ${new URL(frame.url()).pathname.replace(/\/d\/[^/]+/, '/d/<daemon>')}`,
          );
      });
      await page.goto(target.url);
      // The code goes in after the navigation, where no tool echoes it.
      await page.evaluate(fragment => {
        window.location.hash = fragment;
      }, target.fragment);
      await pageSettled(page);
      await page.getByRole('button', { name: 'Connect' }).click();
      await page.waitForFunction(
        () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
        null,
        { timeout: 60_000 },
      );
      const offer = page.locator('[data-first-passkey-offer]');
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
      url = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/onboarding/name`;
    }, 300_000);
    afterAll(async () => {
      await world?.stop();
    });

    /** Opens the quiet page at `width` and waits until the machine reads "Online" over this carrier. */
    const quietPage = async (width: number): Promise<void> => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url);
      expect(await waitWords(page, 'Online', 30_000)).toBeDefined();
      if (carrier === 'relayed') expect(world.relay?.open().client).toBeGreaterThan(0);
    };

    /** Asserts every measured repeat after all of them ran, so a failing run still says how many failed. */
    const claim = (what: string, times: readonly (number | undefined)[], lives: readonly number[]): void => {
      console.log(
        `RESTORE ${carrier} ${what}: online (and staying online ${SETTLE_MS / 1000} s) after ${times.map(time => time ?? 'never').join(', ')} ms`,
      );
      console.log(`RESTORE ${carrier} ${what}: live sessions at the end ${lives.join(', ')}`);
      for (const time of times) {
        expect(time).toBeDefined();
        expect(time as number).toBeLessThanOrEqual(LIMIT_MS);
      }
      for (const live of lives) expect(live).toBeGreaterThan(0);
    };

    for (const width of [390, 1280]) {
      test(`${CUTS} cuts in a row on a quiet page, ${width} px: Online again within ${LIMIT_MS / 1000} s, every one`, async () => {
        await quietPage(width);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.enable');
        const times: (number | undefined)[] = [];
        const lives: number[] = [];
        for (let cut = 0; cut < CUTS; cut += 1) {
          await cdp.send('Network.emulateNetworkConditions', OFFLINE);
          await sleep(4_000);
          const restored = performance.now();
          await cdp.send('Network.emulateNetworkConditions', CLEAN);
          times.push(await waitSettledOnline(page, restored, CAP_MS));
          lives.push(sessions.liveNow());
        }
        await cdp.detach();
        claim(`cut x${CUTS} at ${width}`, times, lives);
      });
    }

    test(`the idle case: quiet for ${Math.round(IDLE_MS / 1000)} s, one cut, no one touches the page`, async () => {
      await quietPage(390);
      // Quiet, but looked at once in a while (a read of the header, never a press), so a page the browser lost is found when it
      // was lost and not at the end.
      for (let waited = 0; waited < IDLE_MS; waited += 30_000) {
        await sleep(Math.min(30_000, IDLE_MS - waited));
        const seen = await header(page);
        if (seen.words !== 'Online')
          console.log(`IDLE ${carrier} after ${Math.round((waited + 30_000) / 1000)} s the header says ${seen.words}`);
      }
      expect((await header(page)).words).toBe('Online'); // idle alone costs nothing
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', OFFLINE);
      await sleep(4_000);
      const restored = performance.now();
      await cdp.send('Network.emulateNetworkConditions', CLEAN);
      const back = await waitSettledOnline(page, restored, CAP_MS);
      const live = sessions.liveNow();
      await cdp.detach();
      claim(`idle ${Math.round(IDLE_MS / 1000)} s`, [back], [live]);
    });

    test(`the junie recipe (4 x offline 4 s then throttled 6 s): Online within ${LIMIT_MS / 1000} s of the throttle lifting`, async () => {
      await quietPage(390);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      for (let cycle = 0; cycle < 4; cycle += 1) {
        await cdp.send('Network.emulateNetworkConditions', OFFLINE);
        await sleep(4_000);
        await cdp.send('Network.emulateNetworkConditions', THROTTLED);
        await sleep(6_000);
      }
      const lifted = performance.now();
      await cdp.send('Network.emulateNetworkConditions', CLEAN);
      const back = await waitSettledOnline(page, lifted, CAP_MS);
      const live = sessions.liveNow();
      await cdp.detach();
      claim('junie recipe at 390', [back], [live]);
    });
  });
}
