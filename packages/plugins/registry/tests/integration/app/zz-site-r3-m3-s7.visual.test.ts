/** THROWAWAY (never merged): the website's segment 7 MAIN, round 3: the real install review a share link opens, "IT WILL RUN" down to "Install · confirm with passkey",
 * shot at 400 css px wide (the laptop picture: the page shows it at 500 px and more, so its text reads at 14 css px or more) and at 390 (the phone picture), dpr 2, light + dark.
 * Made-up data only. Where the sheet has less than 12 px under its own Install button, the picture gets air of the sheet's own colour (nothing foreign is drawn in). */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import { pick } from './zz-site-r3-m3-pick.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const ENTRY = 'fixtures/zz-site-r3-m3-s7-scene.tsx';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', ENTRY], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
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

/** [window width, file name] */
const SHOTS = [
  [400, 's7-main-r3-1280'],
  [390, 's7-main-r3-390'],
] as const;

describe('segment 7 main, round 3: what a share link brings, in full', () => {
  for (const [w, name] of SHOTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`${name} ${scheme}`, async () => {
        const touch = w < 600;
        const ctx = await browser.newContext({ viewport: { width: w, height: 1500 }, colorScheme: scheme, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
        try {
          const page = await ctx.newPage();
          const errors: string[] = [];
          page.on('pageerror', e => errors.push(String(e)));
          page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
          await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&piece=review-mcp`);
          try {
            await page.waitForSelector('[data-registry-sheet="public-install"]', { timeout: 20_000 });
          } catch (e) {
            console.log(`WAITFAIL ${name} errors: ${errors.join(' || ').slice(0, 600)} BODY: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`);
            throw e;
          }
          // the person picks which of THEIR OWN secrets the program gets (the only way the Install button turns on)
          await pick(page, '[data-registry-secret-picker]', 'NOTES_TOKEN');
          await settled(page);
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(1_200);
          const r = await page.evaluate(() => {
            const sheet = document.querySelector('[data-registry-sheet="public-install"]') as HTMLElement;
            const panel = (sheet.closest('[role="dialog"]') ?? sheet) as HTMLElement;
            const body = document.querySelector('[data-review-body]') as HTMLElement;
            const button = document.querySelector('[data-registry-install]') as HTMLElement;
            const p = panel.getBoundingClientRect();
            const b = body.getBoundingClientRect();
            const i = button.getBoundingClientRect();
            const s = getComputedStyle(panel);
            const text = [...sheet.querySelectorAll<HTMLElement>('*')].filter(el => el.children.length === 0 && (el.textContent ?? '').trim() !== '');
            const sizes = [...new Set(text.map(el => getComputedStyle(el).fontSize))].sort((a, c) => Number.parseFloat(a) - Number.parseFloat(c));
            const above = (document.querySelector('[data-review-body]') as HTMLElement).previousElementSibling as HTMLElement | null;
            return {
              x: p.left, y: b.top - 12, width: p.width, height: p.bottom - (b.top - 12),
              padBottom: Math.max(0, 12 - Math.round(p.bottom - i.bottom)),
              panel: `${String(Math.round(p.left))},${String(Math.round(p.top))} ${String(Math.round(p.width))}x${String(Math.round(p.height))}`,
              body: `${String(Math.round(b.top))}..${String(Math.round(b.bottom))}`,
              button: `${String(Math.round(i.top))}..${String(Math.round(i.bottom))}`,
              aboveBottom: above === null ? 'none' : String(Math.round(above.getBoundingClientRect().bottom)),
              radius: s.borderRadius, border: s.borderBottomWidth, bg: s.backgroundColor,
              disabled: button.hasAttribute('disabled'), button: button.textContent ?? '',
              sizes, inter: document.fonts.check('14px Inter'),
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              tail: sheet.innerText.slice(-260),
            };
          });
          console.log(`MEASURE ${name} ${scheme} ${JSON.stringify(r)}`);
          const png = await page.screenshot({ clip: { x: r.x, y: r.y, width: r.width, height: r.height } });
          const conv = await ctx.newPage();
          const b64 = await conv.evaluate(async ([data, pad]) => {
            const img = new Image();
            img.src = 'data:image/png;base64,' + data;
            await img.decode();
            const W = img.naturalWidth;
            const H = img.naturalHeight;
            const c = document.createElement('canvas');
            c.width = W;
            c.height = H + pad;
            const g = c.getContext('2d')!;
            if (pad > 0) {
              // the sheet's own colour just above its bottom edge (24 px in, past a corner)
              const one = document.createElement('canvas');
              one.width = 1;
              one.height = 1;
              const og = one.getContext('2d')!;
              og.drawImage(img, 24, H - 3, 1, 1, 0, 0, 1, 1);
              const q = og.getImageData(0, 0, 1, 1).data;
              g.fillStyle = `rgb(${String(q[0])},${String(q[1])},${String(q[2])})`;
              g.fillRect(0, 0, c.width, c.height);
            }
            g.drawImage(img, 0, 0);
            return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
          }, [png.toString('base64'), r.padBottom * 2] as const);
          await conv.close();
          await writeFile(join(OUT, `${name}-${scheme}.png`), png);
          const webp = Buffer.from(b64, 'base64');
          await writeFile(join(OUT, `${name}-${scheme}.webp`), webp);
          console.log(`SHOT ${name} ${scheme} css ${String(Math.round(r.width))}x${String(Math.round(r.height + r.padBottom))} webp ${String(webp.length)} errors ${JSON.stringify(errors)}`);
          if (errors.length > 0) throw new Error(errors.join('\n'));
        } finally {
          await ctx.close();
        }
      }, 120_000);
});
