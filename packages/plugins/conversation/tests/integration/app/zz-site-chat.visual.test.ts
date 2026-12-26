/** THROWAWAY (never merged): real-Chrome pictures of real chat pieces with made-up data, for the website. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const ONLY = (process.env.FY_ONLY ?? '').split(',').filter(Boolean);
const SCENES = { chat: 'zz-site-chat-scene.tsx', files: 'zz-site-files-scene.tsx', themes: 'zz-site-themes-scene.tsx', voice: 'zz-site-voice-scene.tsx' } as const;
type Key = keyof typeof SCENES;
const SCENE_CSS = `html,body,#root{height:100%;margin:0}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;inset:0;position:fixed}.scene-chat .fy-transcript-shell{flex:1 1 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}`;

let browser: Browser;
let durian = '';
const built = new Map<Key, { css: string; js: string }>();
const failed = new Map<Key, string>();
const directories: string[] = [];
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

const build = async (key: Key): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), `ferretry-site-${key}-`));
  directories.push(directory);
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', `fixtures/${SCENES[key]}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build ${key} failed ${code}\n${stderr.slice(-3000)}\n${stdout.slice(-1500)}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  built.set(key, { css: await readFile(m.css, 'utf8'), js: await readFile(m.js, 'utf8') });
};

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  for (const key of Object.keys(SCENES) as Key[]) {
    if (ONLY.length > 0 && !ONLY.includes(key)) continue;
    try {
      await build(key);
      console.log(`BUILT ${key}`);
    } catch (error) {
      failed.set(key, String(error));
      console.log(`BUILD FAILED ${key}: ${String(error)}`);
    }
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      const [, kind, key] = path.split('/');
      const scene = built.get(key as Key);
      if (scene === undefined) return new Response('no', { status: 404 });
      if (kind === 'js') return new Response(scene.js, { headers: { 'content-type': 'text/javascript' } });
      if (kind === 'p')
        return new Response(
          `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${scene.css}</style><style>${durian}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/js/${key}"></script></body></html>`,
          { headers: { 'content-type': 'text/html' } },
        );
      return new Response('no', { status: 404 });
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  for (const directory of directories) await rm(directory, { force: true, recursive: true });
});

interface Session { page: Page; errors: string[]; close: () => Promise<void> }
const open = async (key: Key, query: string, scheme: 'light' | 'dark', w: number, h: number): Promise<Session> => {
  const reason = failed.get(key);
  if (reason !== undefined) throw new Error(reason);
  const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: w < 500, isMobile: w < 500 });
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
  await page.goto(`${origin}/p/${key}?theme=studio-${scheme}&${query}`);
  return { page, errors, close: async () => await context.close() };
};

const report = async (name: string, path: string, page: Page, errors: string[], w: number): Promise<void> => {
  const bytes = (await stat(path)).size;
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log(`SHOT ${name} ${bytes} bytes; errors ${errors.length}; overflow-x ${overflow}; w ${w}${errors.length ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

/** A picture of the chat rows (union of every `[data-transcript-kind]`), with a little air. */
const shootRows = async (page: Page, name: string, errors: string[], w: number, pad = 12): Promise<void> => {
  const clip = await page.evaluate(pad => {
    const rows = [...document.querySelectorAll('[data-transcript-kind]')].map(el => el.getBoundingClientRect());
    if (rows.length === 0) return null;
    const left = Math.max(0, Math.min(...rows.map(r => r.left)) - pad);
    const top = Math.max(0, Math.min(...rows.map(r => r.top)) - pad);
    const right = Math.min(window.innerWidth, Math.max(...rows.map(r => r.right)) + pad);
    const bottom = Math.min(window.innerHeight, Math.max(...rows.map(r => r.bottom)) + pad);
    return { x: left, y: top, width: right - left, height: bottom - top };
  }, pad);
  if (clip === null) throw new Error('no transcript rows to shoot');
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path, clip });
  console.log(`CLIP ${name} ${Math.round(clip.width)}x${Math.round(clip.height)} css px`);
  await report(name, path, page, errors, w);
};

const SIZES = [[390, 1900], [1280, 1250]] as const;
const SCHEMES = ['light', 'dark'] as const;

describe('chart and picture in an answer', () => {
  for (const [w, h] of SIZES) for (const scheme of SCHEMES)
    it(`chart ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('chat', 'piece=chart', scheme, w, h);
      try {
        await page.waitForSelector('[data-fy-render-type="chart"] canvas', { timeout: 60_000 });
        await page.waitForSelector('[data-fy-render-type="svg"] img', { timeout: 60_000 });
        await page.waitForTimeout(2500);
        await shootRows(page, `chat-chart-${w}-${scheme}`, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('edit card with a diff', () => {
  for (const [w, h] of SIZES) for (const scheme of SCHEMES)
    it(`card ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('chat', 'piece=card', scheme, w, h);
      try {
        await page.waitForSelector('[data-transcript-kind="tool"]', { timeout: 60_000 });
        await page.waitForTimeout(400);
        for (let i = 0; i < 4; i++) {
          const b = page.locator('.fy-transcript button[aria-expanded="false"]');
          if ((await b.count()) === 0) break;
          await b.first().click();
          await page.waitForTimeout(300);
        }
        await page.waitForTimeout(500);
        await shootRows(page, `chat-diff-card-${w}-${scheme}`, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('files panel and git diff', () => {
  for (const [w, h, cw] of [[390, 760, 390], [1280, 800, 760]] as const) for (const scheme of SCHEMES)
    it(`files ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('files', `w=${cw}&h=${w === 390 ? 640 : 600}`, scheme, w, h);
      try {
        await page.waitForSelector('[aria-label^="Open file login-form.ts"]', { timeout: 60_000 });
        await page.waitForTimeout(600);
        const shot = page.locator('#shot');
        const browse = join(OUT, `chat-diff-files-${w}-${scheme}.png`);
        await shot.screenshot({ path: browse });
        await report(`chat-diff-files-${w}-${scheme}`, browse, page, errors, w);
        await page.locator('[aria-label^="Open file login-form.ts"]').first().click();
        await page.waitForSelector('[aria-label^="Show git diff for"]', { timeout: 30_000 });
        await page.locator('[aria-label^="Show git diff for"]').first().click();
        await page.waitForSelector('.kt-fs-diff-line', { timeout: 30_000 });
        await page.waitForTimeout(600);
        const diff = join(OUT, `chat-diff-view-${w}-${scheme}.png`);
        await shot.screenshot({ path: diff });
        await report(`chat-diff-view-${w}-${scheme}`, diff, page, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('themes', () => {
  for (const [w, h] of [[390, 1500], [1280, 1000]] as const) for (const scheme of SCHEMES)
    it(`picker ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('themes', 'piece=picker', scheme, w, h);
      try {
        await page.waitForSelector('[data-palette-chip]', { timeout: 60_000 });
        await page.waitForTimeout(1200);
        const path = join(OUT, `chat-themes-picker-${w}-${scheme}.png`);
        await page.locator('#shot').screenshot({ path });
        await report(`chat-themes-picker-${w}-${scheme}`, path, page, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
  for (const scheme of SCHEMES)
    it(`side 1280 ${scheme}`, async () => {
      const { page, errors, close } = await open('themes', 'piece=side', scheme, 1280, 900);
      try {
        await page.waitForSelector('[data-transcript-kind]', { timeout: 60_000 });
        for (let i = 0; i < 6; i++) {
          const b = page.locator('.fy-transcript button[aria-expanded="false"]');
          if ((await b.count()) === 0) break;
          await b.first().click().catch(() => undefined);
          await page.waitForTimeout(250);
        }
        await page.waitForTimeout(1200);
        const path = join(OUT, `chat-themes-side-1280-${scheme}.png`);
        await page.locator('#shot').screenshot({ path });
        await report(`chat-themes-side-1280-${scheme}`, path, page, errors, 1280);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('voice in the composer', () => {
  for (const [w, h] of [[390, 844], [1280, 800]] as const) for (const scheme of SCHEMES)
    it(`voice ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('voice', `piece=voice${w === 390 ? '&compact=1' : ''}`, scheme, w, h);
      try {
        await page.waitForSelector('textarea', { timeout: 60_000 });
        await page.waitForSelector('[data-voice-mode-start]', { timeout: 30_000 });
        await page.waitForTimeout(500);
        const idle = join(OUT, `chat-voice-idle-${w}-${scheme}.png`);
        await page.locator('.fy-chat-input').screenshot({ path: idle });
        await report(`chat-voice-idle-${w}-${scheme}`, idle, page, errors, w);
        await page.locator('[data-voice-mode-start]').click();
        await page.waitForSelector('[data-voice-mode-controls]', { timeout: 30_000 });
        await page.evaluate(() => { (window as unknown as { __loud: boolean }).__loud = true; });
        await page.waitForTimeout(1500);
        const path = join(OUT, `chat-voice-${w}-${scheme}.png`);
        await page.locator('.fy-chat-input').screenshot({ path });
        await report(`chat-voice-${w}-${scheme}`, path, page, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('the whole chat on a phone', () => {
  for (const scheme of SCHEMES)
    it(`phone ${scheme}`, async () => {
      const { page, errors, close } = await open('voice', 'piece=phone', scheme, 390, 844);
      try {
        await page.waitForSelector('textarea', { timeout: 60_000 });
        await page.waitForSelector('[data-transcript-kind="tool"]', { timeout: 60_000 });
        await page.waitForTimeout(400);
        for (let i = 0; i < 4; i++) {
          const b = page.locator('.fy-transcript button[aria-expanded="false"]');
          if ((await b.count()) === 0) break;
          await b.first().click().catch(() => undefined);
          await page.waitForTimeout(300);
        }
        await page.waitForTimeout(800);
        const path = join(OUT, `chat-phone-${scheme}.png`);
        await page.screenshot({ path });
        await report(`chat-phone-${scheme}`, path, page, errors, 390);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});
