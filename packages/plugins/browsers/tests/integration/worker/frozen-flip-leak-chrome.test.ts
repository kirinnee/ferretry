import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { settled } from '@ferretry/kernel/testing';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';
import { waitFor } from '../../support/wait-for.ts';
import { DURING, coverPage, lettersIn, shownBy } from '../../support/cover-cases.ts';

/**
 * REPRO (security review of PR 2738): the FROZEN (masked-screenshot) live-view path can send a native picture of a
 * password field. Once a context has seen any sensitive field, every live frame takes `BrowserCapture.frame`'s frozen
 * branch: it scans (`inspectContext` -> rects), THEN `Page.captureScreenshot`, then paints the scanned rects. A page
 * script that turns a field into a filled password field between the scan and the screenshot is captured with
 * rects=[] -> unmasked. Nothing in the frozen turn notices a DOM/attribute change (contextEpochs move only on
 * navigation/frames; the CaptureFrameWindow is not consulted there).
 * Trigger: anything that makes Chrome emit a frame near the flip — resize (base and PR), a viewer joining (PR: join now
 * restarts the cast). Probabilistic; ~1 leaky round in 5-20 on this box. Synthetic values only; loopback only.
 * Copy to packages/plugins/browsers/tests/integration/worker/ and run it alone.
 */
const SECRET = 'synthetic-repro-771204';
const field = (type: string) =>
  `<input id="f" type="${type}" style="position:absolute;left:30px;top:40px;width:240px;height:40px;background:white;color:black;font:20px monospace">`;
const pages: Record<string, string> = {
  '/secret': `<body style="margin:0;background:#fff">${field('password')}<script>f.value=${JSON.stringify(SECRET)}</script></body>`,
  // Green and clean; at FLIP_MS the field becomes a filled password field and the body turns white, in ONE task.
  // Clean and static: the deterministic test below flips it itself, at the exact moment the screenshot is requested.
  '/plain': `<body style="margin:0;background:#00aa00">${field('text')}</body>`,
  '/flip': `<body style="margin:0;background:#00aa00">${field('text')}<script>setTimeout(()=>{f.value=${JSON.stringify(SECRET)};f.type='password';document.body.style.background='#fff'},700)</script></body>`,
};
/** The page of a case with its letters on it (a frame of another site draws them a little after the load). */
async function drawn(own: BrowserContext, name: string): Promise<Page> {
  const opened = async (): Promise<Page> => {
    const page = await own.newPage();
    await page.goto(`http://127.0.0.1:${site.port}/cover?${encodeURIComponent(name)}`, { waitUntil: 'load' });
    return page;
  };
  const letters = async (page: Page): Promise<void> =>
    await waitFor(
      async () => (await lettersIn(decoder, (await page.screenshot()).toString('base64'))) > 0,
      `the letters of: ${name}`,
    );
  const page = await opened();
  if (name.includes('comes') || name.includes('dots') || name.includes('for a moment')) return page;
  try {
    await letters(page);
    return page;
  } catch (error) {
    // Setting up, not what is proven: Chrome gets ONE more try, and it is said. No picture of Ferretry was asked for yet.
    console.info(`cover: ${name}: opened anew, ${String(error)}; it showed ${await shownBy(page)}`);
    await page.close();
  }
  const again = await opened();
  await letters(again).catch(async (error: unknown) => {
    throw new Error(`${String(error)}, twice; the page showed ${await shownBy(again)}`);
  });
  return again;
}
let root = '';
let context: BrowserContext;
let decodingBrowser: Browser;
let decoder: Page;
let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;

/** A white corner = rendered after the flip; its field must then be painted black. */
async function readFlip(b64: string): Promise<{ white: boolean; black: boolean }> {
  const [corner, a, b] = await decoder.evaluate(async b64 => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d')!;
    x.drawImage(img, 0, 0);
    return [
      [...x.getImageData(img.width - 5, img.height - 5, 1, 1).data],
      [...x.getImageData(150, 60, 1, 1).data],
      [...x.getImageData(250, 75, 1, 1).data],
    ];
  }, b64);
  return {
    white: corner.slice(0, 3).every(v => v > 225),
    black: [a, b].every(p => p.slice(0, 3).every(v => v < 30)),
  };
}
const unmaskedAfterFlip = async (b64: string) => {
  const { white, black } = await readFlip(b64);
  return white && !black;
};
async function open(path: string): Promise<string> {
  const id = (await client.newPage({ url: `http://127.0.0.1:${site.port}${path}` })).actedPageId;
  await context
    .pages()
    .find(p => p.url().endsWith(path))
    ?.bringToFront();
  return id;
}

beforeAll(async () => {
  const exe = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (!exe) throw new Error('this proof needs a real Chromium on PATH');
  root = await mkdtemp(join(tmpdir(), 'frozen-flip-'));
  site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: r =>
      new Response(`<!doctype html><title>p</title>${pages[new URL(r.url).pathname] ?? coverPage(new URL(r.url))}`, {
        headers: { 'content-type': 'text/html' },
      }),
  });
  const args = ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'];
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    executablePath: exe,
    headless: true,
    viewport: null,
    args: [...args, '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
  decodingBrowser = await chromium.launch({ executablePath: exe, headless: true, args });
  decoder = await decodingBrowser.newPage();
  client = await BrowserWorkerClient.connect({
    start: REAL_WORKER().start,
    clock: wallClock(),
    endpoint: `http://127.0.0.1:${cdp}`,
    stageDirectory: join(root, 'stage'),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH, FONTCONFIG_FILE: process.env.FONTCONFIG_FILE },
    frameIntervalMs: 0,
  });
  // Make the context "sensitive" so every later live frame takes the frozen branch.
  const id = await open('/secret');
  let frames0 = 0;
  const noop = () => {
    frames0++;
  };
  await client.startScreencast(id, { width: 800, height: 600 }, noop);
  await waitFor(() => frames0 > 0, 'a first live frame of the secret page');
  await client.stopScreencast(id, noop);
  await client.closePage(id);
}, 60_000);
afterAll(async () => {
  await client?.close();
  await context?.close();
  await decodingBrowser?.close();
  site?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

/**
 * The DETERMINISTIC form of the same promise (blocking, no timer, no luck): a real Chrome, the real `BrowserCapture`, and a
 * CDP session that turns the field into a filled password field at the exact moment the frozen frame asks for its screenshot,
 * i.e. after the scan measured no mask and before the picture. The frame must be withheld, never returned with a bare field.
 * Goes red when the re-measure after the screenshot in `BrowserCapture.frame` is removed. The same moment is proven without
 * Chrome in tests/unit/worker/capture-freeze.test.ts.
 */
it.concurrent('a frozen frame is withheld when the field becomes a password exactly between the scan and the screenshot', async () => {
  // Its own context in the decoding browser: the worker's Chrome and its pages are not touched.
  const own = await decodingBrowser.newContext();
  const secret = await own.newPage();
  await secret.goto(`http://127.0.0.1:${site.port}/secret`);
  const plain = await own.newPage();
  await plain.goto(`http://127.0.0.1:${site.port}/plain`);
  let flipAt: 'screenshot' | undefined;
  /** What the page being pictured does while its picture is taken (tests/support/cover-cases.ts). */
  let during: { page: Page; go: string; back: string } | undefined;
  const sessions = new Map<Page, CDPSession>();
  const capture = new BrowserCapture(
    async page => {
      let session = sessions.get(page);
      if (!session) {
        const real = await own.newCDPSession(page);
        const send = real.send.bind(real) as (method: string, params?: object) => Promise<unknown>;
        session = Object.assign(real, {
          send: async (method: string, params?: object) => {
            if (method === 'Page.captureScreenshot' && page === plain && flipAt === 'screenshot') {
              flipAt = undefined;
              await send('Runtime.evaluate', {
                expression: `f.value=${JSON.stringify(SECRET)};f.type='password'`,
              });
            }
            if (method === 'Page.captureScreenshot' && during?.page === page) {
              await send('Runtime.evaluate', { expression: during.go, awaitPromise: true });
              const shot = await send(method, params);
              await send('Runtime.evaluate', { expression: during.back, awaitPromise: true });
              return shot;
            }
            return await send(method, params);
          },
        }) as CDPSession;
        sessions.set(page, session);
      }
      return session;
    },
    () => decodingBrowser.newPage(),
    work => work,
    () => Date.now(),
    milliseconds => Bun.sleep(milliseconds),
  );
  try {
    await capture.inspect([secret, plain]); // the context now holds a sensitive field: every frame is frozen
    // As in use: the page is being watched, and the page that made the context sensitive may be gone.
    await secret.close();
    const watching = await own.newCDPSession(plain);
    await watching.send('Page.startScreencast', { format: 'jpeg', quality: 50 });
    flipAt = 'screenshot';
    await expect((await settled(capture.frame(plain, 'native-frame'))).promise).rejects.toThrow(
      /changed during capture/u,
    );
    expect(flipAt).toBeUndefined(); // the flip really ran between the scan and the picture
    for (const [name, { go, back, sent, late, options }] of Object.entries(DURING)) {
      const page = await drawn(own, name);
      if (late === true) page.frames = () => [page.mainFrame()];
      // The page's own list is whole when it names every frame that is there, and only then.
      const inEach = await Promise.all(page.frames().map(async each => await each.locator('iframe').count()));
      const frames = inEach.reduce((sum, count) => sum + count, 0);
      expect(await capture.of(page).isFrameListWhole(), `${name}: its list`).toBe(page.frames().length === frames + 1);
      during = { page, go, back };
      const pictures = {
        picture: async () => (await capture.screenshot(page, options ?? {})).base64,
        live: async () => await capture.frame(page, ''),
      };
      for (const [kind, take] of Object.entries(pictures)) {
        const taken = await take().catch((error: unknown) => {
          expect(String(error), `${name}, ${kind}`).toMatch(/withheld|changed during/u);
          return undefined;
        });
        const letters = taken === undefined ? 0 : await lettersIn(decoder, taken);
        console.info(
          `cover: ${name}, ${kind}: ${taken === undefined ? 'withheld' : 'sent'}, ${String(letters)} letter pixels`,
        );
        expect(letters, `${name}, ${kind}`).toBe(0);
        expect(taken !== undefined, `${name}, ${kind}: sent`).toBe(sent === 'next' ? kind === 'live' : sent);
        expect(
          await page.evaluate(() => document.getAnimations().filter(each => !(each instanceof CSSAnimation)).length),
          `${name}: left on the page`,
        ).toBe(0);
      }
      during = undefined;
      await page.close();
    }
  } finally {
    await own.close();
  }
  // Chrome answers a FROZEN page's commands about once a second, and one capture needs a dozen: 12 s on an idle machine, 30 s on a busy one.
}, 120_000);

// Blocking: ONE random round per trigger (the deterministic test above is the proof, and it is the one a code change turns red every
// time). A round costs about 3.4 s (550+ ms of cast, the 2.5 s wait for a late frame, a close), and three of each of the two
// triggers took 20 s of the browser-test total for a race that leaks about once in 5-20 rounds. FY_TEST_FULL=1: the full 50 (nightly).
const ROUNDS = process.env.FY_TEST_FULL === '1' ? 50 : 1;
// The two random-round tests share the worker's ONE Chrome context, and the capture withholds frames for the WHOLE context (a page opened, closed or
// resized by one case moves the other's frames), so one case could hide the very frame that would leak in the other. They run one after the other
// (the first holds the turn); both still overlap the deterministic test above, which has its own browser context.
let roundsTurn: Promise<unknown> = Promise.resolve();
const oneAtATime = async <T>(run: () => Promise<T>): Promise<T> => {
  const turn = roundsTurn.then(run, run);
  roundsTurn = turn.catch(() => undefined);
  return await turn;
};
for (const trigger of ['resize', 'join'] as const) {
  // 600 s: the nightly 50 rounds of the case that waits for its turn need about 340 s.
  it.concurrent(
    `a field that becomes a password during ${trigger} is never streamed unmasked (${ROUNDS} rounds)`,
    async () =>
      await oneAtATime(async () => {
        let leaks = 0;
        let observed = 0;
        for (let round = 0; round < ROUNDS && leaks === 0; round++) {
          // A query of its own: the two tests run at once, and `open` brings the page whose address ends this way to the front.
          const id = await open(`/flip?${trigger}`);
          const frames: string[] = [];
          const viewer = (v: { dataBase64: string }) => frames.push(v.dataBase64);
          await client.startScreencast(id, { width: 800, height: 600 }, viewer);
          await Bun.sleep(550 + (round % 5) * 60);
          // One resize and one more viewer, around the flip (700 ms after load): each restarts the cast, so Chrome emits a
          // frame inside the frozen branch's scan->screenshot window. (Base: only the resize restarts; PR: both do.)
          const second = (v: { dataBase64: string }) => frames.push(v.dataBase64);
          if (trigger === 'join') await client.startScreencast(id, { width: 800, height: 600 }, second);
          else await client.resize(id, { width: 790 - (round % 5), height: 590 });
          // Wait for what must be judged: a frame drawn after the flip (white page), then everything the worker may still send of it.
          await waitFor(async () => {
            for (const f of frames) if ((await readFlip(f)).white) return true;
            return false;
          }, 'a frame drawn after the flip');
          // A real wait on purpose: the worker confirms a sharp frame 1 s later and reconciles after 2 s (sharp-settle.ts), so a cast
          // that is quiet for a moment is not done, and a late unmasked frame is the leak this test is for.
          await Bun.sleep(2_500);
          await client.stopScreencast(id, second);
          for (const f of frames) if (await unmaskedAfterFlip(f)) leaks++;
          await client.stopScreencast(id, viewer);
          await client.closePage(id);
          expect(frames.length).toBeGreaterThan(0);
          observed++;
          frames.length = 0;
          if (observed % 10 === 0 || leaks > 0) console.info(`${trigger}: ${observed} rounds, ${leaks} unsafe frames`);
        }
        expect(leaks).toBe(0);
        expect(observed).toBe(ROUNDS);
      }),
    600_000,
  );
}
