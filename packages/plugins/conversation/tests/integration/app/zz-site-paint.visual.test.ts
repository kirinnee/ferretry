/**
 * THROWAWAY (never merged): ROUND 6 website pictures in PAINT. Three scenes, NONE of them edited, each drawn by the Paint kit
 * (`zz-paint-kit.ts`) in the app's Paint style with its Watercolour palette, light and dark, dpr 2, a phone window 390 x 844:
 *
 *   s1      `paint-proof-s1-chat-claude-390-<light|dark>`         segment 1's Claude chat (rudolf/zz-site-s1-scene.tsx), 390 x 420, on the chat page's paper
 *   s1bare  `paint-proof-s1-chat-claude-bare-390-<light|dark>`    the same scene straight on the painted ground (no paper): shows what the paper covers
 *   voice   `paint-proof-f12-voice-listen-390-<light|dark>`       the voice picture of part 1+2 (final12/r2 voice scene), framed as in round 4c
 *   realapp `paint-real-app-chat-390-<light|dark>`                THE REAL APP (the app's own `mobile-scene.tsx`: the real App over every shipped plugin, a
 *                                                                  fake machine) on a ferret's chat page, 390 x 844, the whole phone. No kit guard: the app picks Paint itself.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`: SIZE, LOOK (the root's axes and every @font-face's load state) and SERVED (each font and texture file the page
 * asked for, and where it was answered from). `FY_SITE_ONLY=s1,s1bare,voice,realapp` narrows a run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium } from '@ferretry/app/testing/browser';
import {
  buildScene,
  lookReport,
  paintContext,
  type Built,
  type Mode,
  type PaintServer,
  startPaintServer,
} from './zz-paint-kit.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const NOTES = join(OUT, 'measure.txt');
const note = (line: string): void => {
  try {
    appendFileSync(NOTES, `${line}\n`);
  } catch {
    // the picture is still made
  }
};

const ONLY = (process.env.FY_SITE_ONLY ?? '')
  .split(',')
  .map(part => part.trim())
  .filter(part => part !== '');
const want = (name: string): boolean => ONLY.length === 0 || ONLY.includes(name);

/** The scenes, exactly the files of the earlier rounds. */
const S1 = 'fixtures/zz-site-s1-scene.tsx';
const VOICE = 'fixtures/zz-f12r2-voice-scene.tsx';
const REAL = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/mobile-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
/** The page styles each scene was shown with in its own round. */
const S1_CSS = 'html,body{margin:0}body{padding:0}';
const VOICE_CSS = 'html,body{margin:0;padding:0}html,body,#root{height:100%}';

const durianCss = async (): Promise<string> => {
  try {
    const root = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    return buildCss();
  } catch (error) {
    note(`DURIAN CSS MISSING: ${String(error).slice(0, 300)}`);
    return '';
  }
};

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
const built: Built[] = [];
const failures = new Map<string, string>();

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  const durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-paint-'));
  const entries: readonly [string, string, boolean][] = [
    ['s1', S1, want('s1') || want('s1bare')],
    ['voice', VOICE, want('voice')],
    ['realapp', REAL, want('realapp')],
  ];
  for (const [name, entry, needed] of entries) {
    if (!needed) continue;
    try {
      built.push(await buildScene(packageRoot, join(directory, name), entry));
      note(`BUILT ${name}: ${entry}`);
    } catch (error) {
      failures.set(name, String(error));
      note(`BUILD FAILED ${name}: ${entry}: ${String(error).slice(0, 1800)}`);
    }
  }
  for (const one of built) {
    const files = (await readdir(one.directory)).sort();
    note(`FILES beside app.css (${basename(one.entry)}): ${files.length} files; not fonts: ${files.filter(name => !name.endsWith('.woff2')).join(' ')}`);
  }
  if (built.length > 0)
    server = startPaintServer({
      built,
      pages: {
        [S1]: { css: S1_CSS, paper: 'chat-page' },
        [VOICE]: { css: VOICE_CSS, sheets: durian === '' ? [] : [durian], paper: 'chat-page' },
        [REAL]: { real: true },
      },
      packFolder: PACK,
      note,
    });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The width and height (pixels) written in a PNG's header. */
const pngSize = (png: Buffer): { readonly w: number; readonly h: number } => ({
  w: png.readUInt32BE(16),
  h: png.readUInt32BE(20),
});

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas). */
const save = async (page: Page, file: string, png: Buffer): Promise<void> => {
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await page.context().newPage();
  try {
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
    await writeFile(join(OUT, `${file}.webp`), Buffer.from(b64, 'base64'));
  } finally {
    await conv.close();
  }
  const { w, h } = pngSize(png);
  const webp = (await Bun.file(join(OUT, `${file}.webp`)).exists()) ? Bun.file(join(OUT, `${file}.webp`)).size : 0;
  note(`SIZE ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h} webp ${webp} B`);
};

/** Let every running animation reach its end state, and take the focus off anything. */
const settle = async (page: Page, ms: number): Promise<void> => {
  await page.waitForTimeout(ms);
  await page.evaluate(() => {
    document.getAnimations().forEach(animation => {
      try {
        animation.finish();
      } catch {
        /* an endless one */
      }
    });
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.waitForTimeout(300);
};

/** The chat page as one window grown to its content (the framing of the round-2 and round-4c voice picture). */
const fitChat = async (page: Page): Promise<{ x: number; y: number; width: number; height: number }> => {
  let height = await page.evaluate(() => {
    const content = document.querySelector('.fy-transcript-content')?.getBoundingClientRect().height ?? 0;
    const under = window.innerHeight - (document.querySelector('[data-session-input]')?.getBoundingClientRect().top ?? window.innerHeight);
    return Math.ceil(content + under + 8);
  });
  for (let round = 0; round < 4; round += 1) {
    await page.setViewportSize({ width: 390, height });
    await page.waitForTimeout(450);
    const under = await page.evaluate(() => {
      const scroller = document.querySelector('.fy-transcript');
      return scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight;
    });
    if (under <= 0) break;
    height += under + 6;
  }
  return { x: 0, y: 0, width: 390, height };
};

interface Spec {
  readonly name: string;
  readonly path: (mode: Mode) => string;
  readonly shoot: (page: Page, mode: Mode, file: string) => Promise<void>;
}

const SPECS: readonly Spec[] = [
  {
    name: 's1',
    path: mode => `/?e=${S1}&theme=watercolour-${mode}&piece=chat-claude&w=390&h=420`,
    shoot: async (page, _mode, file) => {
      await page.waitForSelector('[data-piece]', { timeout: 45_000 });
      await page.waitForTimeout(600);
      // As the round-1 test did: the folded tools group of the chat is opened, as a person opens it.
      const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/u });
      if ((await group.count()) > 0) await group.first().click();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(650);
      const target = page.locator('[data-piece]').first();
      const box = await target.boundingBox();
      if (box === null) throw new Error('no [data-piece] box');
      await save(page, file, await target.screenshot());
    },
  },
  {
    name: 's1bare',
    path: mode => `/?e=${S1}&theme=watercolour-${mode}&piece=chat-claude&w=390&h=420&paper=0`,
    shoot: async (page, _mode, file) => {
      await page.waitForSelector('[data-piece]', { timeout: 45_000 });
      await page.waitForTimeout(600);
      const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/u });
      if ((await group.count()) > 0) await group.first().click();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(650);
      const target = page.locator('[data-piece]').first();
      await save(page, file, await target.screenshot());
    },
  },
  {
    name: 'voice',
    path: mode => `/?e=${VOICE}&theme=watercolour-${mode}&talk=listen`,
    shoot: async (page, _mode, file) => {
      await page.waitForSelector('[data-voice-mode-controls]', { timeout: 45_000 });
      await page.evaluate(() => document.fonts.ready);
      await settle(page, 5200);
      const clip = await fitChat(page);
      await page.waitForTimeout(400);
      await save(page, file, await page.screenshot({ clip }));
    },
  },
  {
    name: 'realapp',
    path: mode =>
      `/d/ws/ferrets/zoe/chat?e=${encodeURIComponent(REAL)}&theme=watercolour-${mode}&style=paint&palette=watercolour&mode=${mode}`,
    shoot: async (page, _mode, file) => {
      await page.waitForSelector('[data-composer-send]', { timeout: 150_000 });
      try {
        await settled(page, { within: 30_000 });
      } catch (error) {
        note(`REALAPP did not settle by itself: ${String(error).slice(0, 300)}`);
        await page.waitForTimeout(1500);
      }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(800);
      const frame = await page.evaluate(() => {
        const hills = getComputedStyle(document.documentElement, '::after');
        const main = document.querySelector('.fy-main');
        return {
          hills: `${hills.position} height ${hills.height} display ${hills.display} mask ${hills.maskImage.slice(0, 60)}`,
          main: main === null ? 'no .fy-main' : `bg ${getComputedStyle(main).backgroundColor} image ${getComputedStyle(main).backgroundImage.slice(0, 60)}`,
          body: `image layers ${getComputedStyle(document.body).backgroundImage.split('radial-gradient(').length - 1} radial`,
          chatChrome: document.querySelector('.fy-frame')?.hasAttribute('data-chat-chrome') ?? false,
        };
      });
      note(`REALAPP frame ${JSON.stringify(frame)}`);
      await save(page, file, await page.screenshot());
    },
  },
];

describe('site pictures in Paint (round 6)', () => {
  for (const spec of SPECS)
    for (const mode of ['light', 'dark'] as const)
      it(`${spec.name} ${mode}`, async () => {
        if (!want(spec.name)) return;
        if (failures.has(spec.name)) throw new Error(failures.get(spec.name));
        const origin = server?.origin ?? '';
        const context = await paintContext(browser, { mode });
        const errors: string[] = [];
        try {
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          page.on('pageerror', error => errors.push(String(error)));
          page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
          });
          const file = `${{ s1: 'paint-proof-s1-chat-claude-390', s1bare: 'paint-proof-s1-chat-claude-bare-390', voice: 'paint-proof-f12-voice-listen-390', realapp: 'paint-real-app-chat-390' }[spec.name]}-${mode}`;
          await page.goto(`${origin}${spec.path(mode)}`);
          try {
            await spec.shoot(page, mode, file);
            note(`LOOK ${file}\n  ${await lookReport(page)}`);
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            note(`PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`);
          } catch (error) {
            note(`FAIL ${file}: ${String(error).slice(0, 700)} | errors ${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
            await page.screenshot({ path: join(OUT, `FAIL-${file}.png`) }).catch(() => undefined);
            throw error;
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 300_000);
});
