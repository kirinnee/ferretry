import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { settled } from '@ferretry/kernel/testing';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { type ProcessWorkers, REAL_WORKER } from '../../support/process-workers.ts';
import { waitFor } from '../../support/wait-for.ts';
import { wallClock } from '../../support/wall-clock.ts';

const VALUE = 'synthetic-related-native-482913';
// Playwright's own Chrome pipe, read under Bun, hands a reply over only when the event loop next wakes: with no timer due,
// each DevTools answer waited ~1 s, so a capture's handful of DOM commands ran into its 5 s bound on a loaded runner. The
// worker reads its pipe through `Bun.file` and does not wait like this; a short tick keeps this file's own reads prompt.
let awake: ReturnType<typeof setInterval> | undefined;
beforeAll(() => {
  awake = setInterval(() => undefined, 10);
});
afterAll(() => clearInterval(awake));

/**
 * ONE WORLD PER ROW: its own site, its own Chrome with its own profile, its own worker. The rows share nothing, so they run side by side
 * (`it.concurrent`) and the file takes the time of its slowest row, not the sum of six Chrome starts.
 */
interface World {
  readonly context: BrowserContext;
  readonly client: BrowserWorkerClient;
  readonly workers: ProcessWorkers;
  readonly target: Page;
  readonly source: Page;
  readonly targetId: string;
  readonly close: () => Promise<void>;
}
async function openWorld(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'g27-context-'));
  const site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () =>
      new Response('<!doctype html><title>Context</title><input id="secret" type="password"><p id="echo"></p>', {
        headers: { 'content-type': 'text/html' },
      }),
  });
  const origin = `http://context.localhost:${String(site.port)}`;
  const context = await chromium.launchPersistentContext(join(root, 'profile'), {
    executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
    headless: true,
    viewport: null,
    args: [
      '--no-sandbox',
      '--no-proxy-server',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND',
    ],
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname.endsWith('.localhost') && url.port === String(site.port)) await route.continue();
    else await route.abort();
  });
  // Chrome chose the port itself (`0`) and writes it where it keeps its own record of it, now and then only after it answered Playwright.
  let cdp = 0;
  await waitFor(async () => {
    const record = await Bun.file(join(root, 'profile', 'DevToolsActivePort'))
      .text()
      .catch(() => '');
    cdp = Number(record.split('\n')[0]);
    return cdp > 0;
  }, 'the port Chrome writes down');
  // The captured tab precedes the source in context order, so discovery must finish before geometry is masked.
  const target = await context.newPage();
  await target.goto(`${origin}/target`);
  const source = await context.newPage();
  await source.goto(`${origin}/source`);
  const workers = REAL_WORKER();
  const client = await BrowserWorkerClient.connect({
    start: workers.start,
    clock: wallClock(),
    endpoint: `http://127.0.0.1:${cdp}`,
    stageDirectory: join(root, 'stage'),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH },
    frameIntervalMs: 0,
  });
  const targetId = (await client.location()).pages.find(page => page.url.endsWith('/target'))?.id ?? '';
  const close = async (): Promise<void> => {
    await client.close().catch(() => undefined);
    await context.close();
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  };
  if (!targetId) {
    await close().catch(() => undefined);
    throw new Error('target page missing');
  }
  return { context, client, workers, target, source, targetId, close };
}
/**
 * At most THREE worlds stand at once: each is a whole Chrome (a persistent profile and its renderers, measured about 1.4 GB of resident
 * memory each), and six of them together took 8 GB, more than a small CI machine has. Three keep the file near its slowest row
 * and cost about 4 GB at the worst moment.
 */
const WORLDS_AT_ONCE = 3;
let standing = 0;
const waiting: (() => void)[] = [];
async function takeAPlace(): Promise<void> {
  if (standing < WORLDS_AT_ONCE) {
    standing += 1;
    return;
  }
  await new Promise<void>(resolve => waiting.push(resolve));
}
function giveBackAPlace(): void {
  const next = waiting.shift();
  if (next === undefined) standing -= 1;
  else next();
}
/** A row's world, closed when the row ends however it ends. */
async function inAWorld(row: (world: World) => Promise<void>): Promise<void> {
  await takeAPlace();
  try {
    await inAPlacedWorld(row);
  } finally {
    giveBackAPlace();
  }
}
/** The row's own error comes first, whatever the clean-up says after it. A clean-up that fails alone is red too, and says that the row held. */
async function inAPlacedWorld(row: (world: World) => Promise<void>): Promise<void> {
  const world = await openWorld();
  let own: { readonly error: unknown } | undefined;
  try {
    await row(world);
  } catch (error) {
    own = { error };
  }
  try {
    await world.close();
  } catch (error) {
    if (own === undefined) throw new Error('the row itself held; only its clean-up failed', { cause: error });
    console.error('the clean-up failed as well, after the error of the row itself:', error);
  }
  if (own !== undefined) throw own.error;
}

async function fillRelated({ source, target }: World) {
  await source.locator('#secret').fill(VALUE);
  await target.evaluate(value => {
    document.title = value;
    const echo = document.querySelector('#echo');
    if (!echo) throw new Error('fixture echo missing');
    echo.textContent = value;
  }, VALUE);
}

for (const mode of ['text', 'snapshot', 'a11y'] as const) {
  it.concurrent(
    `first ${mode} capture discovers a newly filled native field in another tab`,
    () =>
      inAWorld(async world => {
        await fillRelated(world);
        const result = await world.client.read(world.targetId, { mode });
        expect(JSON.stringify(result)).not.toContain(VALUE);
        expect(result.text).toContain('[redacted]');
      }),
    60_000,
  );
}

it.concurrent('first PDF export discovers a newly filled native field in another tab', () =>
  inAWorld(async world => {
    const { client, target, source, targetId } = world;
    await fillRelated(world);
    await expect((await settled(client.pdf(targetId))).promise).rejects.toThrow(/sensitive/u);
    // And a status, whose own inspection is the first to meet a value: nothing else is asked between this filling and it.
    const typed = `${VALUE}-again`;
    await source.locator('#secret').fill(typed);
    await target.evaluate(value => {
      document.title = `Title ${value}`;
    }, typed);
    const status = await client.location(targetId);
    expect(status.title).toBe('Title [redacted]');
    expect(JSON.stringify(status)).not.toContain(typed);
  }));

it.concurrent(
  'first screenshot discovers another tab before painting an echoed value',
  () =>
    inAWorld(async world => {
      const { client, target, source, context, workers, targetId } = world;
      await fillRelated(world);
      await target.evaluate(() => {
        document.querySelector('#echo')?.setAttribute('style', 'color:magenta;font:28px monospace');
      });
      const result = await client.screenshot(targetId);
      // Decode in the test-owned blank tab, not an agent eval through the masking boundary.
      const decoder = await context.newPage();
      const magenta = await decoder.evaluate(async base64 => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('fixture image decoder unavailable');
        drawing.drawImage(image, 0, 0);
        const pixels = drawing.getImageData(0, 0, image.width, image.height).data;
        let count = 0;
        for (let at = 0; at < pixels.length; at += 4)
          if ((pixels[at] ?? 0) > 220 && (pixels[at + 1] ?? 255) < 30 && (pixels[at + 2] ?? 0) > 220) count++;
        return count;
      }, result.screenshotBase64);
      expect(magenta).toBe(0);

      // The worker dies in the middle of a picture: what it put on the page ends by itself, even where the page paused it.
      const covers = () => source.evaluate(() => document.getAnimations().length);
      const sourceId = (await client.location()).pages.find(page => page.url.endsWith('/source'))?.id ?? '';
      // On a busy machine a picture can be over before the page gets to look, and no cover ever comes again: that look ends, and another is taken.
      const over: string[] = [];
      let cut: Promise<string> | undefined;
      while (cut === undefined) {
        if (over.length === 5)
          throw new Error(`the page saw no cover in five pictures, which ended: ${over.join(', ')}`);
        const covered = source.evaluate(
          () =>
            new Promise<void>(resolve => {
              delete document.documentElement.dataset.lookNoMore;
              const look = () =>
                document.getAnimations().length > 0 || document.documentElement.dataset.lookNoMore !== undefined
                  ? resolve()
                  : void setTimeout(look, 0);
              look();
            }),
        );
        const picture = client.screenshot(sourceId).then(
          () => 'done',
          () => 'cut',
        );
        const ended = await Promise.race([covered.then(() => undefined), picture]);
        if (ended === undefined) cut = picture;
        else {
          over.push(ended);
          await source.evaluate(() => {
            document.documentElement.dataset.lookNoMore = '';
          });
          await covered;
          // What the last picture put on the page is no cover of the next.
          await waitFor(async () => (await covers()) === 0, 'the end of the last picture’s cover');
        }
      }
      workers.crash(0);
      const held = await source.evaluate(() => {
        const all = document.getAnimations();
        for (const each of all) each.pause();
        return all.length;
      });
      // Said apart from a cover that is missing: the picture was over before the worker died, so this row met no cut picture.
      expect(await cut, 'the picture was done before the worker died').toBe('cut');
      expect(held, 'the cover the dead worker left').toBe(1);
      await waitFor(async () => (await covers()) === 0, 'the end of the cover');
      expect(await source.evaluate(() => getComputedStyle(document.querySelector('#secret') as Element).opacity)).toBe(
        '1',
      );
    }),
  60_000,
);

it.concurrent(
  'clean native frames take one selector scan per page, no snapshots and no renderer freeze',
  () =>
    inAWorld(async world => {
      const { target, source, context } = world;
      await source.close();
      for (const page of context.pages()) await page.setContent('<!doctype html><p>Clean page</p>');
      const commands: string[] = [];
      const sessions = new Map<Page, Awaited<ReturnType<BrowserContext['newCDPSession']>>>();
      // Counted on EVERY session: the guard scans over one of its own, pictures and freezes go over the page's shared one
      const attach = context.newCDPSession.bind(context);
      context.newCDPSession = async subject => {
        const session = await attach(subject);
        const send = session.send.bind(session);
        session.send = ((method: string, params: never) => {
          commands.push(method);
          return send(method as never, params);
        }) as typeof session.send;
        return session;
      };
      const capture = new BrowserCapture(
        async page => {
          const session = sessions.get(page) ?? (await context.newCDPSession(page));
          sessions.set(page, session);
          return session;
        },
        async () => {
          throw new Error('clean frames need no compositor');
        },
        // Bounded like the worker's own: an unbounded capture outlives this test's timeout and Bun waits on it for good.
        work => Promise.race([work, Bun.sleep(5_000).then(() => Promise.reject(new Error('capture did not answer')))]),
        () => Date.now(),
        milliseconds => Bun.sleep(milliseconds),
      );
      await expect(
        (await settled(capture.frame(target, 'unprimed-native-pixels', Date.now() / 1000))).promise,
      ).rejects.toThrow();
      // The setup above leaves page and DOM events in flight, and each one rightly voids a clean scan (a frame is only trusted
      // between two scans nothing changed in): prime until one holds, then count the commands of a frame of its own.
      for (let attempt = 0; attempt < 40; attempt++) {
        if (
          await capture.frame(target, 'primed-native-pixels', Date.now() / 1000).then(
            () => true,
            () => false,
          )
        )
          break;
        await Bun.sleep(25);
      }
      await Bun.sleep(5);
      commands.length = 0;
      expect(await capture.frame(target, 'synthetic-native-pixels', Date.now() / 1000)).toBe('synthetic-native-pixels');
      expect(commands.filter(method => method === 'DOM.performSearch')).toHaveLength(context.pages().length);
      expect(commands).not.toContain('Page.setWebLifecycleState');
      expect(commands).not.toContain('DOMSnapshot.captureSnapshot');
      await target.evaluate(() => {
        const host = document.createElement('div');
        document.body.append(host);
        host.attachShadow({ mode: 'closed' }).innerHTML = '<input autocomplete="one-time-code">';
      });
      await expect((await settled(capture.frame(target, 'unsafe-old-pixels'))).promise).rejects.toThrow(/sensitive/u);
    }),
  60_000,
);
