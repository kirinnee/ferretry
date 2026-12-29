import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

/**
 * THE LIVE VIEW'S FIRST FRAME, AGAINST A REAL CHROME AND THE REAL WORKER.
 *
 * A viewer that attaches to a page that is not moving gets ONE native frame from Chrome, and no second one until the
 * page repaints. The frame guard (`worker/capture`) withholds a native frame until a clean field scan brackets its
 * render time, so that scan has to be primed BEFORE Chrome renders the frame and must not be invalidated by the start
 * itself. When the start ran inside the renderer write it is itself (`startScreencast` and `resize` are renderer writes),
 * the prime was refused ("a renderer write is in flight"), the one frame was withheld, and the viewer waited for ever.
 *
 * The other half is the guard's own promise, which must not move: a page that holds a filled password field is never
 * streamed as native pixels, before or after the start.
 *
 * Synthetic values only; every listener is on an OS-chosen loopback port and no request leaves the machine.
 */

const SECRET = 'synthetic-first-frame-482913';

/** A real, decodable PNG (Chrome keeps only pictures it can decode): a red disc on blue. */
function iconPng(size: number): Buffer {
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      const inside = (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size / 3) ** 2;
      raw.set([inside ? 200 : 30, 40, inside ? 40 : 200, 255], y * row + 1 + x * 4);
    }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
/** How many times Chrome asked this site for its icon (never, in the run that finds it in its own profile). */
let iconRequests = 0;
const WAIT_MS = 8_000;

const page = (
  field: string,
): string => `<!doctype html><title>First frame</title><body style="margin:0;background:#fff">
<style>input { position:absolute;left:30px;top:40px;width:240px;height:40px;background:white;color:black;font:20px monospace }</style>
<h1 style="position:absolute;top:120px;left:30px">Still page</h1>${field}</body>`;

let root = '';
let context: BrowserContext;
let decodingBrowser: Browser;
let decoder: Page;
let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;
let pageId = '';

/** Frames a viewer receives, and a way to wait for the Nth. A wait that never ends is the bug, so it fails at WAIT_MS. */
function viewer() {
  const frames: string[] = [];
  let wake: (() => void) | undefined;
  return {
    listener: (value: { dataBase64: string }) => {
      frames.push(value.dataBase64);
      wake?.();
    },
    count: () => frames.length,
    async frame(number: number, what: string): Promise<string> {
      const late = Bun.sleep(WAIT_MS).then(() => {
        throw new Error(`no ${what} in ${String(WAIT_MS)} ms: the guard withheld the only frame a still page sends`);
      });
      await Promise.race([
        late,
        (async () => {
          while (frames.length < number)
            await new Promise<void>(resolve => {
              wake = resolve;
            });
        })(),
      ]);
      return frames[number - 1] ?? '';
    },
  };
}

/** The field's box is painted black, and the rest of a picture of a white page is clear. */
async function fieldPaintedOver(base64: string): Promise<void> {
  const [covered, clear] = await decoder.evaluate(async base64 => {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Chromium did not provide a canvas decoder');
    ctx.drawImage(image, 0, 0);
    return [
      [...ctx.getImageData(250, 75, 1, 1).data],
      [...ctx.getImageData(image.width - 5, image.height - 5, 1, 1).data],
    ];
  }, base64);
  expect(clear.slice(0, 3).every(channel => channel > 235)).toBe(true);
  expect(covered.slice(0, 3).every(channel => channel < 20)).toBe(true);
}

async function open(path: string): Promise<void> {
  pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}${path}` })).actedPageId;
  const raw = context.pages().find(each => each.url().endsWith(path));
  await raw?.bringToFront();
}

/**
 * A script changes the page's title with no navigation (Chrome sends no target event for it): the daemon's client must hear a record
 * and the list then holds the new title, within a few seconds. An assertion of the first test, not a test of its own: a real Chrome
 * test is the slowest kind, and this file already starts one.
 */
async function titleFollowsAScript(): Promise<void> {
  const told: string[] = [];
  client.onPageChanged(id => told.push(id));
  await open('/retitle');
  try {
    // Each record the daemon hears is a reason to read the list: the title is right on one of them, or it never is.
    const deadline = Date.now() + 2_900;
    let heard = 0;
    let title = '';
    while (title !== 'second name' && Date.now() < deadline) {
      await Bun.sleep(100);
      // The list is read only when a record arrived since the last read, as the app does: the test never polls the title itself.
      if (told.length === heard) continue;
      heard = told.length;
      title = (await client.location()).pages.find(each => each.id === pageId)?.title ?? '';
    }
    expect(title).toBe('second name');
  } finally {
    await client.closePage(pageId);
    pageId = '';
  }
}

/**
 * A site Chrome saw in an earlier run: it keeps the icon in its profile and does not fetch it again, so the worker (which only watches
 * fetches) used to show a globe. It now reads the picture from Chrome's own profile. An assertion of the first test, not a test of
 * its own: a real Chrome test is the slowest kind, and this file already starts one.
 */
async function iconOfAUsedProfile(): Promise<void> {
  const before = iconRequests;
  await open('/icon-used');
  try {
    expect(await iconWithin(pageId, 4_000)).toStartWith('data:image/png;base64,');
    // Chrome asked the site for nothing in this run: the picture came from its own profile.
    expect(iconRequests).toBe(before);
  } finally {
    await client.closePage(pageId);
    pageId = '';
  }
  // The same icon address named by a page Chrome cannot fetch it for (its policy allows no image): an ordinary page of the profile shows
  // the picture the profile keeps; an incognito page and a secure ferret's page, which are watched like any other, must not learn from the
  // shared profile that it has seen the site (red without the choice: they would show it).
  await open('/icon-named');
  try {
    expect(await iconWithin(pageId, 4_000)).toStartWith('data:image/png;base64,');
  } finally {
    await client.closePage(pageId);
    pageId = '';
  }
  for (const options of [{ incognito: true }, { secureContext: 'icon-check' }]) {
    const private_ = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/icon-named`, ...options }))
      .actedPageId;
    try {
      expect(await iconWithin(private_, 2_500)).toBeUndefined();
    } finally {
      await client.closePage(private_);
    }
  }
  expect(iconRequests).toBe(before);
}

/** The page's icon, as soon as the status has one, or nothing once `within` ms have passed. */
async function iconWithin(id: string, within: number): Promise<string | undefined> {
  for (let waited = 0; waited < within; waited += 200) {
    await Bun.sleep(200);
    const favicon = (await client.location()).pages.find(each => each.id === id)?.favicon;
    if (favicon !== undefined) return favicon;
  }
  return undefined;
}

describe('the live view’s first frame', () => {
  beforeAll(async () => {
    const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
    if (!executablePath) throw new Error('this proof needs a real Chromium on PATH');
    root = await mkdtemp(join(tmpdir(), 'first-frame-chrome-'));
    site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const path = new URL(request.url).pathname;
        if (path === '/icon-used.png') {
          iconRequests += 1;
          return new Response(new Uint8Array(iconPng(32)), {
            headers: { 'content-type': 'image/png', 'cache-control': 'no-store' },
          });
        }
        // Names the icon the profile kept, with a policy that lets Chrome fetch no image: Chrome asks for nothing, the page shows none of its own.
        if (path === '/icon-named')
          return new Response('<!doctype html><title>named</title><link rel="icon" href="/icon-used.png">', {
            headers: { 'content-type': 'text/html', 'content-security-policy': "img-src 'none'" },
          });
        if (path === '/icon-used')
          return new Response('<!doctype html><title>used</title><link rel="icon" href="/icon-used.png">', {
            headers: { 'content-type': 'text/html' },
          });
        // A title a script sets with no navigation (Chrome sends no target event for it): "first name", then "second name".
        if (path === '/retitle')
          return new Response(
            '<!doctype html><title>first name</title><script>setTimeout(() => { document.title = "second name"; }, 700)</script>',
            { headers: { 'content-type': 'text/html' } },
          );
        const field =
          path === '/secret'
            ? `<input id="secret" type="password"><script>document.querySelector('#secret').value=${JSON.stringify(SECRET)}</script>`
            : '<input id="plain" type="text">';
        return new Response(page(field), { headers: { 'content-type': 'text/html' } });
      },
    });
    const args = ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'];
    // A USED profile: an earlier Chrome saw this site and kept its icon (it writes the file as it closes). The browser below finds that
    // icon in its own profile, asks the site for nothing, and the worker must still show it (worker/adapters/favicon-store.ts).
    const earlier = await chromium.launchPersistentContext(join(root, 'profile'), {
      executablePath,
      headless: true,
      args,
    });
    const visit = await earlier.newPage();
    await visit.goto(`http://127.0.0.1:${String(site.port)}/icon-used`);
    for (let waited = 0; iconRequests === 0 && waited < 5_000; waited += 100) await Bun.sleep(100);
    await Bun.sleep(300);
    await earlier.close();
    context = await chromium.launchPersistentContext(join(root, 'profile'), {
      executablePath,
      headless: true,
      viewport: null,
      args: [...args, '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    // Chrome chose the port itself (`0`) and wrote it where it keeps its own record of it.
    const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
    // A test-owned decoder, outside the worker's browser, sees only the returned picture.
    decodingBrowser = await chromium.launch({ executablePath, headless: true, args });
    decoder = await decodingBrowser.newPage();
    client = await BrowserWorkerClient.connect({
      start: REAL_WORKER().start,
      clock: wallClock(),
      endpoint: `http://127.0.0.1:${String(cdp)}`,
      stageDirectory: join(root, 'stage'),
      environment: { HOME: process.env.HOME, PATH: process.env.PATH },
      profile: join(root, 'profile'),
      frameIntervalMs: 0,
    });
  }, 60_000);

  afterAll(async () => {
    if (pageId) await client?.closePage(pageId).catch(() => undefined);
    await client?.close();
    await context?.close();
    await decodingBrowser?.close();
    site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('shows a still page at once, again after the screen is resized, and again after it navigates, when it takes the input that names it; and a script’s new title reaches the daemon', async () => {
    await open('/plain');
    const seen = viewer();
    const documents: number[] = [];
    await client.startScreencast(
      pageId,
      { width: 800, height: 600 },
      seen.listener,
      document => document !== undefined && documents.push(document),
    );
    try {
      await seen.frame(1, 'first frame');
      const before = seen.count();
      await client.resize(pageId, { width: 700, height: 500 });
      await seen.frame(before + 1, 'frame after the resize');
      const resized = seen.count();
      await client.navigate(pageId, `http://127.0.0.1:${String(site.port)}/plain-two`);
      await seen.frame(resized + 1, 'frame after the navigation');
      // Told of the page it joined and of the new one; a resize is no new document.
      expect(documents).toHaveLength(2);
      const field = context
        .pages()
        .find(each => each.url().endsWith('/plain-two'))
        ?.locator('#plain');
      await field?.focus();
      const type = async (text: string, document?: number) =>
        await client.dispatchInput(pageId, { kind: 'insertText', text }, document);
      await type('old', documents[0]);
      await type('new', documents[1]);
      expect(await field?.inputValue()).toBe('new');
      // A step inside the page is no new document either.
      await field?.evaluate(() => void history.pushState({}, '', '/plain-three'));
      await type('er', documents[1]);
      expect(await field?.count()).toBe(1);
      expect(
        await context
          .pages()
          .find(each => each.url().endsWith('/plain-three'))
          ?.locator('#plain')
          .inputValue(),
      ).toBe('newer');
    } finally {
      await client.stopScreencast(pageId, seen.listener);
      await client.closePage(pageId);
      pageId = '';
    }
    await titleFollowsAScript();
    await iconOfAUsedProfile();
  }, 45_000);

  it('keeps a filled password field painted over in the first frame and in the one after a resize', async () => {
    await open('/secret');
    const seen = viewer();
    await client.startScreencast(pageId, { width: 800, height: 600 }, seen.listener);
    try {
      await fieldPaintedOver(await seen.frame(1, 'first frame'));
      const before = seen.count();
      await client.resize(pageId, { width: 800, height: 600 });
      await fieldPaintedOver(await seen.frame(before + 1, 'frame after the resize'));
    } finally {
      await client.stopScreencast(pageId, seen.listener);
      await client.closePage(pageId);
      pageId = '';
    }
  }, 30_000);

  it('paints a filled password field over in the first frame of a viewer that joins a running cast', async () => {
    await open('/secret');
    const first = viewer();
    const second = viewer();
    await client.startScreencast(pageId, { width: 800, height: 600 }, first.listener);
    try {
      await fieldPaintedOver(await first.frame(1, 'first frame'));
      // A screen that reconnected joins the running cast: the restart's first frame is inspected like any other.
      await client.startScreencast(pageId, { width: 800, height: 600 }, second.listener);
      await fieldPaintedOver(await second.frame(1, 'first frame of the viewer that joined'));
    } finally {
      await client.stopScreencast(pageId, first.listener);
      await client.stopScreencast(pageId, second.listener);
      await client.closePage(pageId);
      pageId = '';
    }
  }, 30_000);
});
