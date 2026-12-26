/** THROWAWAY (never merged): pictures of real app pieces for the website, made-up data. FINAL round 3 (Inter font via FONTCONFIG_FILE; a piece with `clear` is shot on a transparent ground). */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import { air } from './zz-site-r3-bands.ts';
import { ENTRY, PIECES, type Piece } from './zz-site-f78-r3.pieces.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
/** `FY_SITE_ONLY=<part of a name>[,<part of a name>…]` narrows a run to some pieces (a fix round); unset runs all of them. */
const ONLY = (process.env.FY_SITE_ONLY ?? '')
  .split(',')
  .map(part => part.trim())
  .filter(part => part !== '');
const MINE = ONLY.length === 0 ? PIECES : PIECES.filter(each => ONLY.some(part => each.name.includes(part)));
beforeAll(async () => {
  if (MINE.length === 0) return;
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', ENTRY], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8');
  const js = await readFile(m.js, 'utf8');
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: r => {
      const p = new URL(r.url).pathname;
      if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (p === '/favicon.ico') return new Response(null, { status: 204 });
      if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('no', { status: 404 });
    },
  });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory) await rm(directory, { force: true, recursive: true });
});

const saveBoth = async (ctx: BrowserContext, base: string, png: Buffer): Promise<void> => {
  console.log(`AIR ${base.split('/').pop()} ${await air(ctx, png)}`);
  await Bun.write(`${base}.png`, png);
  const conv = await ctx.newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')!.drawImage(img, 0, 0);
      return c.toDataURL('image/webp', 0.92).split(',')[1];
    }, png.toString('base64'));
    await Bun.write(`${base}.webp`, Buffer.from(b64 as string, 'base64'));
  } finally {
    await conv.close();
  }
};

describe('site pieces (final)', () => {
  for (const piece of MINE)
    for (const w of piece.widths)
      for (const scheme of ['light', 'dark'] as const)
        it(
          `${piece.name} ${w} ${scheme}`,
          async () => {
            const touch = w < 600 && piece.desktop !== true;
            const ctx = await browser.newContext({
              viewport: { width: w, height: piece.height ?? (touch ? 1800 : 1500) },
              colorScheme: scheme,
              deviceScaleFactor: 2,
              locale: piece.locale ?? 'en-GB',
              timezoneId: 'UTC',
              ...(touch ? { hasTouch: true, isMobile: true } : {}),
            });
            try {
              const page = await ctx.newPage();
              const errors: string[] = [];
              page.on('pageerror', e => errors.push(String(e)));
              page.on('console', m => {
                if (m.type() === 'error') errors.push(m.text());
              });
              await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&${piece.query}`);
              try {
                await page.waitForSelector(piece.selector, { timeout: 20_000 });
              } catch (e) {
                console.log(
                  'WAITFAIL ' +
                    piece.name +
                    ' errors: ' +
                    errors.join(' || ').slice(0, 600) +
                    ' BODY: ' +
                    (await page.evaluate(() => document.body.innerText)).slice(0, 300),
                );
                throw e;
              }
              if (piece.prep) await piece.prep(page, w);
              await settled(page);
              await page.evaluate(() => document.fonts.ready);
              await page.waitForTimeout(600);
              console.log(`TEXT ${piece.name} ${w} ${scheme} ${JSON.stringify((await page.locator('[data-registry-sheet], [data-download-result]').first().innerText()).slice(0, 420))}`);
              await page.evaluate(() => document.fonts.ready);
              await page.waitForTimeout(900);
              if (piece.shot !== undefined) await page.waitForSelector(piece.shot, { timeout: 10_000 });
              const target = page.locator(piece.shot ?? piece.selector).first();
              const box = await target.boundingBox();
              if (box === null) throw new Error('no box for ' + piece.name);
              const clip = piece.clip === undefined ? undefined : await piece.clip(page, box);
              if (piece.hide !== undefined && piece.hide.length > 0)
                await page.addStyleTag({
                  content: piece.hide.map(rule => `${rule}{display:none !important}`).join('\n'),
                });
              await page.waitForTimeout(200);
              const png = clip === undefined ? await target.screenshot() : await page.screenshot({ clip, omitBackground: piece.clear === true });
              await saveBoth(ctx, join(OUT, `${piece.name}-${w}-${scheme}`), png);
              console.log(
                `SIZE ${piece.name} ${w} ${scheme} element ${Math.round(box.width)}x${Math.round(box.height)} shot ${clip === undefined ? 'element' : `${Math.round(clip.width)}x${Math.round(clip.height)}`} overflow-x ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)} errors ${errors.length} ${errors.slice(0, 2).join(' | ').slice(0, 200)} font ${await page.evaluate(selector => {
                  const el = document.querySelector(selector);
                  const h = el === null ? 0 : Math.round(el.getBoundingClientRect().height);
                  return `${el === null ? 'none' : getComputedStyle(el).fontFamily.slice(0, 24)} / ${document.fonts.check('14px Inter') ? 'inter-loaded' : 'inter-missing'} / shot-el ${h} after-hide`;
                }, piece.shot ?? piece.selector)}`,
              );
              expect(errors).toEqual([]);
            } finally {
              await ctx.close();
            }
          },
          120_000,
        );
});
