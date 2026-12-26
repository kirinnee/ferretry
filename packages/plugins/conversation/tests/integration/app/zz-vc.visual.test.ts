/** THROWAWAY (never merged): real-Chrome pictures of the real composer + Talk button, made-up data, for the website. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const SCENE = 'zz-vc-scene.tsx';

let browser: Browser;
let durian = '';
let built: { css: string; js: string } | undefined;
let buildError = '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const durianCss = async (): Promise<string> => {
  try {
    const root = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    return buildCss();
  } catch (error) {
    console.log(`DURIAN CSS MISSING: ${String(error)}`);
    return '';
  }
};

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-vc-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', `fixtures/${SCENE}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) {
    buildError = `build failed ${code}\n${stderr.slice(-3000)}\n${stdout.slice(-1500)}`;
    console.log(`BUILD FAILED: ${buildError}`);
  } else {
    const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    built = { css: await readFile(m.css, 'utf8'), js: await readFile(m.js, 'utf8') };
    console.log('BUILT');
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (built === undefined) return new Response('no', { status: 404 });
      if (path === '/app.js') return new Response(built.js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${built.css}</style><style>${durian}</style><style>html,body,#root{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Session { page: Page; errors: string[]; close: () => Promise<void> }
const open = async (query: string, scheme: 'light' | 'dark', w: number, h: number): Promise<Session> => {
  if (built === undefined) throw new Error(buildError);
  const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:')) return await route.continue();
    return await route.abort();
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${origin}/?theme=studio-${scheme}&${query}`);
  return { page, errors, close: async () => await context.close() };
};

const save = async (page: Page, name: string, png: Buffer, cssW: number, cssH: number, errors: string[]): Promise<void> => {
  await writeFile(join(OUT, `${name}.png`), png);
  const conv = await page.context().newPage();
  const b64 = await conv.evaluate(async (data: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')?.drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${name}.webp`), webp);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log(`SHOT ${name} css ${Math.round(cssW)}x${Math.round(cssH)}; png ${png.length} B; webp ${webp.length} B; errors ${errors.length}; overflow-x ${overflow}${errors.length ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

const settle = async (page: Page): Promise<void> => {
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    document.getAnimations().forEach(a => { try { a.finish(); } catch { /* endless */ } });
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.waitForTimeout(300);
};

const mounted = async (page: Page, ms: number): Promise<{ textarea: boolean; talk: boolean }> => {
  const textarea = await page.waitForSelector('.fy-composer [data-composer-send], .fy-composer', { timeout: ms }).then(() => true, () => false);
  const talk = textarea ? await page.waitForSelector('[data-voice-mode-start]', { timeout: 3000 }).then(() => true, () => false) : false;
  return { textarea, talk };
};

let best = '0';
describe('probe: which stage mounts the composer', () => {
  for (const stage of ['0', 'a', 'b', 'c'])
    it(`stage ${stage}`, async () => {
      const { page, errors, close } = await open(`stage=${stage}`, 'light', 390, 420);
      try {
        const m = await mounted(page, 20_000);
        const body = await page.evaluate(() => document.body.innerText.slice(0, 500)).catch(() => '?');
        const scene = await page.evaluate(() => document.querySelector('[data-scene-error]')?.textContent ?? '').catch(() => '?');
        console.log(`STAGE ${stage}: textarea=${m.textarea} talk=${m.talk} errors=${errors.slice(0, 3).join(' | ')} scene=${scene.slice(0, 700)} body=${JSON.stringify(body)}`);
        if (m.textarea && m.talk) best = stage;
        await page.screenshot({ path: join(OUT, `PROBE-${stage}.png`) }).catch(() => undefined);
      } finally { await close(); }
    }, 120_000);
});

describe('pictures', () => {
  for (const scheme of ['light', 'dark'] as const) {
    it(`chat-voice-390 ${scheme}`, async () => {
      const { page, errors, close } = await open(`stage=${best}&compact=1`, scheme, 390, 300);
      try {
        const m = await mounted(page, 20_000);
        expect(m.textarea).toBe(true);
        await settle(page);
        const box = await page.locator('.fy-composer').boundingBox();
        if (box === null) throw new Error('no box');
        const clip = { x: 0, y: Math.max(0, box.y - 10), width: 390, height: box.height + 20 };
        await save(page, `chat-voice-390-${scheme}`, await page.screenshot({ clip }), clip.width, clip.height, errors);
      } finally { await close(); }
    }, 120_000);
    it(`chat-phone-390 ${scheme}`, async () => {
      const { page, errors, close } = await open(`stage=${best}&phone=1`, scheme, 390, 420);
      try {
        const m = await mounted(page, 20_000);
        expect(m.textarea).toBe(true);
        await page.waitForSelector('[data-transcript-kind]', { timeout: 20_000 });
        await settle(page);
        await save(page, `chat-phone-390-${scheme}`, await page.screenshot(), 390, 420, errors);
      } finally { await close(); }
    }, 120_000);
  }
});
