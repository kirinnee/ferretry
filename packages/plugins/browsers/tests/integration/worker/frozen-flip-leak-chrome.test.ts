import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { openAt } from '../../support/open-at.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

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
  '/flip': `<body style="margin:0;background:#00aa00">${field('text')}<script>setTimeout(()=>{f.value=${JSON.stringify(SECRET)};f.type='password';document.body.style.background='#fff'},700)</script></body>`,
};
let root = '';
let context: BrowserContext;
let decodingBrowser: Browser;
let decoder: Page;
let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;

/** A white corner = rendered after the flip; its field must then be painted black. */
async function unmaskedAfterFlip(b64: string): Promise<boolean> {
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
  const white = corner.slice(0, 3).every(v => v > 225);
  const black = [a, b].every(p => p.slice(0, 3).every(v => v < 30));
  return white && !black;
}
async function open(path: string): Promise<string> {
  const id = (await openAt(client, `http://127.0.0.1:${site.port}${path}`)).actedPageId;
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
      new Response(`<!doctype html><title>p</title>${pages[new URL(r.url).pathname] ?? ''}`, {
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
  const noop = () => undefined;
  await client.startScreencast(id, { width: 800, height: 600 }, noop);
  await Bun.sleep(800);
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

for (const trigger of ['resize', 'join'] as const) {
  it(`a field that becomes a password during ${trigger} is never streamed unmasked (50 rounds)`, async () => {
    let leaks = 0;
    let observed = 0;
    for (let round = 0; round < 50 && leaks === 0; round++) {
      const id = await open('/flip');
      const frames: string[] = [];
      const viewer = (v: { dataBase64: string }) => frames.push(v.dataBase64);
      await client.startScreencast(id, { width: 800, height: 600 }, viewer);
      await Bun.sleep(550 + (round % 5) * 60);
      // One resize and one more viewer, around the flip (700 ms after load): each restarts the cast, so Chrome emits a
      // frame inside the frozen branch's scan->screenshot window. (Base: only the resize restarts; PR: both do.)
      const second = (v: { dataBase64: string }) => frames.push(v.dataBase64);
      if (trigger === 'join') await client.startScreencast(id, { width: 800, height: 600 }, second);
      else await client.resize(id, { width: 790 - (round % 5), height: 590 });
      await Bun.sleep(2500);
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
    expect(observed).toBe(50);
  }, 300_000);
}
