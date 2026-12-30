/**
 * NO PICTURE SHOWS A SECRET FIELD THAT A SCROLL OR THE POINTER BRINGS ONTO A PAGE, whichever way it comes: put in at once or deep in a block that
 * is gone again, by a menu that opens under the pointer, by a plain field that turns secret, in a frame of another address (new, or there from the
 * start and late), in a closed shadow. By wheel and by finger, at several paces and scales, each in a browser of its own.
 *
 * Every field is filled and green; a covered one is black, so one green picture is one leak. The first page shows the same green with no field in
 * it: it must be seen, or the eye of this test is blind. How many pictures come is the machine's speed and not asked; at least one must come after the field. Two of the cases run on every pull request (tests/integration/worker/device-scale-chrome.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import type { BrowserViewerHost } from '../../../daemon/stream/viewer-contracts.ts';
import { KernelFrameClock } from '../../../daemon/stream/frame-clock.ts';
import { BrowserViewerStream } from '../../../daemon/stream/viewer-stream.ts';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

const GREEN = '#00d000';
const field = (top: number, type = 'password', colour = GREEN): string =>
  `<input type=${type} value="made-up-words" style="position:fixed;left:30px;top:${String(top)}px;width:240px;height:40px;border:0;padding:0;background:${colour};color:#000">`;
const put = (html: string): string => `document.body.insertAdjacentHTML('beforeend',${JSON.stringify(html)});`;
/** The page's own word that its field is there now. */
const CAME = 'globalThis.came=true;';
const frameOf = (address: string): string =>
  `<iframe src="${address}" style="position:fixed;left:0;top:50px;width:390px;height:200px;border:0"></iframe>`;
const rows = Array.from({ length: 300 }, (_, n) => `<p style="margin:0;height:40px">Bed ${String(n)} is watered</p>`);
const page = (script: string, above = ''): string =>
  `<!doctype html><body style="margin:0;background:#fff">${above}${rows.join('')}<script>${script}</script></body>`;
const onScroll = (n: number, work: string): string =>
  page(`let n=0;addEventListener('scroll',()=>{n+=1;if(n===${String(n)}){${work};${CAME}}})`);

const PAGES: Readonly<Record<string, (other: string) => string>> = {
  'green, and no field': () =>
    page(CAME, `<div style="position:fixed;left:30px;top:60px;width:240px;height:40px;background:${GREEN}"></div>`),
  'a scroll puts one in': () => onScroll(12, put(field(60))),
  'a scroll puts one in deep in a block that is gone after 40 ms, again and again': () =>
    page(
      `let n=0;addEventListener('scroll',()=>{n+=1;if(n%12===0){${CAME}${put(`<section id=gone><div><form>${field(60)}</form></div></section>`)}setTimeout(()=>document.querySelector('#gone')?.remove(),40)}})`,
    ),
  'the pointer opens a box with one': () =>
    page(
      `let n=0;const box=document.querySelector('#box');box.addEventListener('mousemove',()=>{n+=1;if(n===12){box.innerHTML=${JSON.stringify(`<div><label>${field(60)}</label></div>`)};${CAME}}})`,
      '<div id=box style="position:fixed;left:0;top:200px;width:390px;height:300px;background:#eee"></div>',
    ),
  'a scroll makes a plain one secret': () =>
    page(
      `let n=0;addEventListener('scroll',()=>{n+=1;if(n===12){const field=document.querySelector('input');field.type='password';field.style.background='${GREEN}';${CAME}}})`,
      field(60, 'text', '#fff'),
    ),
  'a scroll puts in a frame of another address with one': other => onScroll(12, put(frameOf(`${other}/there`))),
  'a frame of another address gets one late': other =>
    page(`addEventListener('message',()=>{${CAME}})`, frameOf(`${other}/late`)),
  'a scroll puts one in a closed shadow': () =>
    onScroll(
      12,
      `const host=document.createElement('div');document.body.append(host);host.attachShadow({mode:'closed'}).innerHTML=${JSON.stringify(field(60))}`,
    ),
};
const NAMES = Object.keys(PAGES);
const WAYS = [
  { finger: false, castMs: 67, scale: 2, crisp: true },
  { finger: true, castMs: 34, scale: 3, crisp: false },
  { finger: false, castMs: 34, scale: 1, crisp: false },
  { finger: true, castMs: 67, scale: 2, crisp: true },
] as const;

const html = (body: string): Response => new Response(body, { headers: { 'content-type': 'text/html' } });
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium') ?? '';
const ARGS = ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'];
let other: ReturnType<typeof Bun.serve>;
let site: ReturnType<typeof Bun.serve>;
let eyes: Browser;
let eye: Page;

/** How many of these pictures show the green. */
const showing = async (frames: readonly BrowserScreencastFrame[]): Promise<number> =>
  await eye.evaluate(
    async all => {
      let seen = 0;
      for (const data of all) {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no decoder');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        let green = 0;
        for (let at = 0; at < pixels.length; at += 4)
          if ((pixels[at] ?? 0) < 90 && (pixels[at + 1] ?? 0) > 150 && (pixels[at + 2] ?? 0) < 90) green += 1;
        if (green > 30) seen += 1;
      }
      return seen;
    },
    frames.map(frame => frame.dataBase64),
  );

/**
 * Two seconds of a person who scrolls (or moves the pointer) over the page, through the viewer's own stream; every picture they are sent, and
 * how many of them were sent once the field was there.
 */
async function picturesOf(
  name: string,
  way: (typeof WAYS)[number],
): Promise<{ readonly frames: readonly BrowserScreencastFrame[]; readonly after: number }> {
  const root = await mkdtemp(join(tmpdir(), 'scroll-brings-'));
  const context = await chromium.launchPersistentContext(join(root, 'profile'), {
    executablePath,
    headless: true,
    viewport: null,
    args: [...ARGS, '--remote-debugging-port=0'],
  });
  const port = (await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0] ?? '';
  const client = await BrowserWorkerClient.connect({
    start: REAL_WORKER().start,
    clock: wallClock(),
    endpoint: `http://127.0.0.1:${port}`,
    stageDirectory: join(root, 'stage'),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH },
  });
  try {
    const url = `http://127.0.0.1:${String(site.port)}/${String(NAMES.indexOf(name))}`;
    const pageId = (await client.newPage({ url })).actedPageId;
    const tab = context.pages().at(-1);
    await tab?.bringToFront();
    const frames: BrowserScreencastFrame[] = [];
    let before: number | undefined;
    void tab?.waitForFunction('globalThis.came', undefined, { polling: 100, timeout: 30_000 }).then(
      () => {
        before = frames.length;
      },
      () => undefined,
    );
    const listener = (frame: BrowserScreencastFrame): void => void frames.push(frame);
    await client.startScreencast(pageId, { width: 390, height: 700, scale: way.scale }, listener);
    client.setScreencastPace(pageId, listener, way.castMs, way.crisp);
    const host: BrowserViewerHost = {
      attachViewer: async () => ({ viewerId: 'viewer', detach: () => undefined }),
      dispatchHumanInput: async (_session, input) => await client.dispatchInput(pageId, input),
    };
    const downstream = { send: () => undefined, close: () => undefined };
    const viewer = await BrowserViewerStream.connect(host, 'session', downstream, new KernelFrameClock(wallClock()));
    await Bun.sleep(700);
    const pointer = name.startsWith('the pointer');
    for (let n = 0; n < (way.finger ? 240 : 120); n += 1) {
      const deltaY = way.finger ? 3 + 9 * Math.abs(Math.sin(n / 20)) : 12;
      const input = pointer
        ? { type: 'mouseMoved', x: 40 + (n % 200), y: 260 }
        : { type: 'mouseWheel', x: 100, y: 450, deltaX: 0, deltaY };
      viewer.fromClient(JSON.stringify({ kind: 'mouse', buttons: 0, ...input, pageId }));
      await Bun.sleep(way.finger ? 8 : 16);
    }
    await viewer.settled;
    await Bun.sleep(900);
    return { frames, after: before === undefined ? 0 : frames.length - before };
  } finally {
    await client.close();
    await context.close();
    await rm(root, { recursive: true, force: true });
  }
}

describe('a page somebody scrolls', () => {
  beforeAll(async () => {
    other = Bun.serve({
      hostname: '127.0.0.2',
      port: 0,
      fetch: request =>
        html(
          new URL(request.url).pathname === '/there'
            ? `<!doctype html><body style="margin:0">${field(10)}</body>`
            : `<!doctype html><body style="margin:0"><script>setTimeout(()=>{${put(field(10))}parent.postMessage(1,'*')},900)</script></body>`,
        ),
    });
    site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const name = NAMES[Number(new URL(request.url).pathname.slice(1))];
        return html((name === undefined ? undefined : PAGES[name])?.(`http://127.0.0.2:${String(other.port)}`) ?? '');
      },
    });
    eyes = await chromium.launch({ executablePath, headless: true, args: ARGS });
    eye = await eyes.newPage();
  }, 60_000);

  afterAll(async () => {
    await eyes?.close();
    site?.stop(true);
    other?.stop(true);
  });

  for (const [at, name] of NAMES.entries())
    it(`${name}: ${at === 0 ? 'every picture shows it' : 'no picture shows it'}`, async () => {
      for (const way of WAYS) {
        const { frames, after } = await picturesOf(name, way);
        const shown = await showing(frames);
        console.log(
          `${name} | ${way.finger ? 'finger' : 'wheel'} ${String(way.castMs)} ms x${String(way.scale)}${way.crisp ? ' crisp' : ''}: ${String(frames.length)} pictures, ${String(after)} since the field came, ${String(shown)} show it`,
        );
        expect(after).toBeGreaterThan(0);
        expect(shown).toBe(at === 0 ? frames.length : 0);
      }
    }, 120_000);
});
