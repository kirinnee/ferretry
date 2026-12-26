/** THROWAWAY (never merged): real-Chrome pictures of real chat pieces with made-up data, for the website. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: w < 500, isMobile: w < 500, reducedMotion: query.includes("piece=side") ? "reduce" : "no-preference" });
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

/** Write the PNG and a WebP (q 0.92, canvas conversion in a fresh page) and say the css size at 1x. */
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

/** Shoot an element by its box. */
const shootBox = async (page: Page, selector: string, name: string, errors: string[]): Promise<void> => {
  const loc = page.locator(selector);
  const box = await loc.boundingBox();
  if (box === null) throw new Error(`no box for ${selector}`);
  await save(page, name, await loc.screenshot(), box.width, box.height, errors);
};

/** A picture of the chat rows (union of every `[data-transcript-kind]`), with a little air. */
const shootRows = async (page: Page, name: string, errors: string[], _w: number, pad = 12): Promise<void> => {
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
  await save(page, name, await page.screenshot({ clip }), clip.width, clip.height, errors);
};

/** Open the tools group and the Edit card (a person's two taps), then let go of the focus so no focus-only stamp shows. */
const expandCard = async (page: Page): Promise<void> => {
  const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/ });
  if ((await group.count()) > 0) { await group.first().click(); await page.waitForTimeout(450); }
  const edit = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /Edit\s*form/ });
  if ((await edit.count()) > 0) { await edit.first().click(); await page.waitForTimeout(450); }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(500);
};

/** Let every running animation reach its end state (a style's entrance fade), then settle. */
const settleLook = async (page: Page): Promise<void> => {
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.getAnimations().forEach(a => { try { a.finish(); } catch { /* endless animation */ } }));
  await page.waitForTimeout(400);
};

/** Shrink #shot to its content (no blank tail): the last drawn leaf, plus a little air. */
const fitShot = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const shot = document.getElementById('shot') as HTMLElement;
    const top = shot.getBoundingClientRect().top;
    let bottom = 0;
    shot.querySelectorAll('*').forEach(el => {
      if (el.children.length > 0 && !(el.textContent ?? '').trim()) return;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width > 0 && (el.children.length === 0 || el.matches('.kt-fs-diff-line,.kt-fs-row'))) bottom = Math.max(bottom, r.bottom);
    });
    shot.style.height = `${Math.ceil(bottom - top + 14)}px`;
  });
  await page.waitForTimeout(300);
};

const debug = async (page: Page, name: string, errors: string[], error: unknown): Promise<never> => {
  await page.screenshot({ path: join(OUT, `FAIL-${name}.png` ) }).catch(() => undefined);
  const body = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '?');
  console.log(`FAILED ${name}: ${String(error).slice(0, 300)} | errors: ${errors.slice(0, 4).join(' | ')} | body: ${body}`);
  throw error;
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
        await expandCard(page);
        await shootRows(page, `chat-diff-card-${w}-${scheme}`, errors, w);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('files panel and git diff', () => {
  for (const [w, h, cw] of [[390, 760, 390], [1280, 800, 760]] as const) for (const scheme of SCHEMES)
    it(`files ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('files', `w=${cw}&h=640`, scheme, w, h);
      try {
        await page.waitForSelector('[aria-label^="Open file login-form.ts"]', { timeout: 60_000 });
        await page.waitForTimeout(600);
        await fitShot(page);
        await shootBox(page, '#shot', `chat-diff-files-${w}-${scheme}`, errors);
        await page.evaluate(() => { (document.getElementById('shot') as HTMLElement).style.height = '640px'; });
        await page.locator('[aria-label^="Open file login-form.ts"]').first().click();
        await page.waitForSelector('[aria-label^="Show git diff for"]', { timeout: 30_000 });
        await page.locator('[aria-label^="Show git diff for"]').first().click();
        await page.waitForSelector('.kt-fs-diff-line', { timeout: 30_000 });
        await page.waitForTimeout(600);
        await fitShot(page);
        await shootBox(page, '#shot', `chat-diff-view-${w}-${scheme}`, errors);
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
        await settleLook(page);
        await shootBox(page, '#shot', `chat-themes-picker-${w}-${scheme}`, errors);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
  for (const scheme of SCHEMES)
    it(`side 1280 ${scheme}`, async () => {
      const { page, errors, close } = await open('themes', 'piece=side', scheme, 1280, 900);
      try {
        await page.waitForSelector('[data-transcript-kind]', { timeout: 60_000 });
        await settleLook(page);
        await shootBox(page, '#shot', `chat-themes-side-1280-${scheme}`, errors);
        expect(errors).toEqual([]);
      } finally { await close(); }
    }, 180_000);
});

describe('voice in the composer', () => {
  for (const [w, h] of [[390, 844], [1280, 800]] as const) for (const scheme of SCHEMES)
    it(`voice ${w} ${scheme}`, async () => {
      const { page, errors, close } = await open('voice', `piece=voice${w === 390 ? '&compact=1' : ''}`, scheme, w, h);
      try {
        try {
        await page.waitForSelector('textarea', { timeout: 25_000 });
        await page.waitForSelector('[data-voice-mode-start]', { timeout: 15_000 });
        await page.waitForTimeout(500);
        await shootBox(page, '.fy-chat-input', `chat-voice-idle-${w}-${scheme}`, errors);
        await page.locator('[data-voice-mode-start]').click();
        await page.waitForSelector('[data-voice-mode-controls]', { timeout: 30_000 });
        await page.evaluate(() => { (window as unknown as { __loud: boolean }).__loud = true; });
        await page.waitForTimeout(1500);
        await shootBox(page, '.fy-chat-input', `chat-voice-${w}-${scheme}`, errors);
        expect(errors).toEqual([]);
        } catch (e) { await debug(page, `voice-${w}-${scheme}`, errors, e); }
      } finally { await close(); }
    }, 90_000);
});

describe('the whole chat on a phone', () => {
  for (const scheme of SCHEMES)
    it(`phone ${scheme}`, async () => {
      const { page, errors, close } = await open('voice', 'piece=phone', scheme, 390, 844);
      try {
        try {
        await page.waitForSelector('textarea', { timeout: 25_000 });
        await page.waitForSelector('[data-transcript-kind="tool"]', { timeout: 25_000 });
        await page.waitForTimeout(400);
        await expandCard(page);
        await save(page, `chat-phone-${scheme}`, await page.screenshot(), 390, 844, errors);
        expect(errors).toEqual([]);
        } catch (e) { await debug(page, `phone-${scheme}`, errors, e); }
      } finally { await close(); }
    }, 90_000);
});
