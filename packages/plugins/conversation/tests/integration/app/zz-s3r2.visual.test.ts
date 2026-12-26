/** THROWAWAY (never merged): real-Chrome pictures of the remote-first pieces (real components, made-up data), for the website. ROUND 2. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const CSS = `html,body{margin:0}body{padding:0}`;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
let bundle: { css: string; js: string } | undefined; let buildError = '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s3r2-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-s3r2-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) { buildError = `build failed ${code}\n${stderr.slice(-4000)}\n${stdout.slice(-2000)}`; console.log(`BUILD FAILED: ${buildError}`); return; }
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  bundle = { css: await readFile(m.css, 'utf8'), js: await readFile(m.js, 'utf8') };
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${bundle.css}</style><style>${CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname;
      const font = /\/(jetbrains-mono-latin-(?:400|700)-normal)(?:-[a-z0-9]+)?\.woff2$/u.exec(p);
      if (font !== null) return new Response(Bun.file(join(packageRoot, `../../../../../app/src/theme/packs/font/jetbrains-mono/${font[1]}.woff2`)), { headers: { 'content-type': 'font/woff2' } });
      if (p === '/app.js') return new Response(bundle?.js ?? '', { headers: { 'content-type': 'text/javascript' } }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

interface Piece { readonly stem: string; readonly piece: string; readonly query: string; readonly settle: 'terminal' | 'browser' | 'takeover' | 'connection'; readonly chip?: string; readonly relay?: boolean; readonly main?: boolean }
/** file stem → scene piece. The two MAIN pictures (the terminal, the take-over) are both 702 tall; a feature is at most 560. */
const PIECES: readonly Piece[] = [
  { stem: 's3-main-r2', piece: 'main', query: '', settle: 'terminal', main: true },
  { stem: 's3-takeover-r2', piece: 'takeover', query: '&h=702', settle: 'browser', main: true },
  { stem: 's3-x-takeover-ask-r2', piece: 'takeover', query: '&h=702&ctl=ask', settle: 'takeover', chip: 'ask', main: true },
  { stem: 's3-x-takeover-owner-r2', piece: 'takeover', query: '&h=702&ctl=owner', settle: 'takeover', chip: 'owner', main: true },
  { stem: 's3-feat2-browser-r2', piece: 'browser', query: '&h=484', settle: 'browser' },
  { stem: 's3-feat3-connection-r2', piece: 'connection-relay', query: '', settle: 'connection', relay: true },
  { stem: 's3-x-connection-direct-r2', piece: 'connection-direct', query: '', settle: 'connection', relay: false },
];

/** The pane sizes the page to its own box (one debounced resize) and the stream then draws the page at that size. */
async function settled(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>('[data-piece] img');
      const pane = (img?.closest('.fy-remote-browser') ?? img?.parentElement) as HTMLElement | null | undefined;
      if (img === null || img === undefined || pane === null || pane === undefined) return false;
      if (!img.complete || img.naturalWidth === 0) return false;
      const box = pane.getBoundingClientRect();
      return Math.abs(img.naturalWidth / img.naturalHeight - box.width / box.height) < 0.02;
    }, undefined, { timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

describe('segment 3 pictures (remote-first), ROUND 2', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const { stem, piece, query, settle, chip, relay, main } of PIECES)
      it(`${stem} ${scheme}`, async () => {
        if (buildError !== '') throw new Error(buildError);
        const ctx = await browser.newContext({ viewport: { width: 390, height: 1100 }, colorScheme: scheme, deviceScaleFactor: 2 });
        try {
          const page = await ctx.newPage();
          const errors: string[] = []; const noise: string[] = [];
          page.on('pageerror', e => errors.push(String(e)));
          page.on('response', r => { if (r.status() >= 400) noise.push(`${String(r.status())} ${r.url().slice(-90)}`); });
          page.on('console', m => { if (m.type() === 'error') noise.push(`console: ${m.text().slice(0, 160)}`); });
          await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&piece=${piece}${query}`);
          await page.waitForSelector('[data-piece]', { timeout: 30_000 });
          if (settle === 'terminal') {
            await page.waitForSelector('[role="toolbar"][aria-label="Terminal keys"]', { timeout: 30_000 });
            await page.waitForFunction(() => (document.querySelector('.xterm-rows')?.textContent ?? '').includes('42 pass'), undefined, { timeout: 30_000 });
            await page.waitForTimeout(900);
          } else if (settle === 'browser') {
            const ok = await settled(page);
            console.log(`PANE ${stem} ${scheme} settled ${String(ok)}`);
          } else if (settle === 'takeover') {
            const ok = await settled(page);
            // A tap on the status dot, as a person does: the card says who holds the page and offers the one button for it.
            await page.waitForSelector(`[data-browser-chip="${chip ?? ''}"]`, { timeout: 15_000 });
            await page.locator('[data-browser-trigger="chip"]').click();
            await page.waitForSelector('[data-browser-chip-detail]', { timeout: 10_000 });
            const under = await page.evaluate(() => {
              const detail = document.querySelector('[data-browser-chip-detail]') as HTMLElement;
              const img = document.querySelector('[data-piece] img') as HTMLImageElement | null;
              const pane = (document.querySelector('.fy-remote-browser') ?? img?.parentElement) as HTMLElement | null;
              if (pane === null) return null;
              const below = Math.round(detail.getBoundingClientRect().bottom - pane.getBoundingClientRect().top + 28);
              (window as unknown as { __s3page: (top: number) => void }).__s3page(Math.max(96, below));
              const box = pane.getBoundingClientRect();
              return { below, detailHeight: Math.round(detail.getBoundingClientRect().height), pane: `${String(Math.round(box.width))}x${String(Math.round(box.height))}`, text: (detail.innerText ?? '').replace(/\n/g, ' | ').slice(0, 200) };
            });
            // the pointer the click left over the dot is moved away
            await page.mouse.move(2, 2);
            await page.waitForTimeout(1500);
            // how the card's first button (Take over / Hand back) is painted: said in the log, because in the first run it drew no fill
            const paint = await page.evaluate(() => {
              const btn = document.querySelector('[data-browser-chip-detail] button') as HTMLElement | null;
              if (btn === null) return null;
              const s = getComputedStyle(btn);
              const r = btn.getBoundingClientRect();
              return { text: btn.textContent, bg: s.backgroundColor, color: s.color, opacity: s.opacity, visibility: s.visibility, clip: s.clipPath, box: `${String(Math.round(r.width))}x${String(Math.round(r.height))}`, accent: s.getPropertyValue('--accent').trim(), accentFg: s.getPropertyValue('--accent-fg').trim(), variant: btn.getAttribute('data-variant'), cls: btn.className.slice(0, 120) };
            });
            console.log(`TAKEOVER ${stem} ${scheme} settled ${String(ok)} detail ${JSON.stringify(under)} button ${JSON.stringify(paint)}`);
          } else if (settle === 'connection') {
            await page.locator('[data-connection-details-toggle]').click();
            // the button is left as it is when nobody is on it: no focus ring, and the pointer the click left over it is moved away
            await page.mouse.move(2, 2);
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await page.waitForSelector('[data-connection-stats]', { timeout: 15_000 });
            await page.waitForTimeout(800);
            // The opened card goes on below (the carrier choice, what each party can see, the runbook link). Those whole blocks are left out,
            // so the card ends with its own bottom edge after its last line about this connection.
            const info = await page.evaluate((onRelay: boolean) => {
              const card = document.querySelector('[data-active-carrier]') as HTMLElement;
              const details = card.querySelector('[data-connection-details]') as HTMLElement;
              const kids = Array.from(details.children) as HTMLElement[];
              const whole = Math.round(card.getBoundingClientRect().height);
              let end = -1;
              if (onRelay) {
                end = kids.findIndex(el => el.classList.contains('text-warn'));
                for (const el of kids.slice(end + 1)) el.style.display = 'none';
              } else {
                const control = details.querySelector('[data-carrier-preference-control]') as HTMLElement;
                control.style.display = 'none';
                end = kids.indexOf(control.nextElementSibling as HTMLElement);
                for (const el of kids.slice(end + 1)) el.style.display = 'none';
              }
              return { whole, end, kept: kids[end]?.textContent?.slice(0, 110) ?? '' };
            }, relay === true);
            await page.waitForTimeout(200);
            const heightOf = (): Promise<number> => page.evaluate(() => Math.round((document.querySelector('[data-active-carrier]') as HTMLElement).getBoundingClientRect().height));
            let height = await heightOf();
            let notes = 'in';
            if (height > 560) {
              // the notes under the figures are whole blocks of their own: out
              await page.evaluate(() => { for (const el of document.querySelectorAll<HTMLElement>('[data-connection-stats] > p')) el.style.display = 'none'; });
              await page.waitForTimeout(200);
              height = await heightOf();
              notes = 'out';
            }
            const text = await page.evaluate(() => (document.querySelector('[data-active-carrier]') as HTMLElement).innerText);
            console.log(`CARD ${stem} ${scheme} whole ${String(info.whole)} height ${String(height)} notes ${notes} ends after block ${String(info.end)} (${info.kept}) text: ${text.replace(/\n/g, ' | ').slice(0, 700)}`);
            if (/not reachable|timed out|1006/iu.test(text)) throw new Error('failure text in the connection card');
          }
          const scrolled = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          const png = await page.locator('[data-piece]').screenshot({ path: join(OUT, `${stem}-390-${scheme}.png`) });
          const size = await page.locator('[data-piece]').evaluate(el => { const r = el.getBoundingClientRect(); return `${String(Math.round(r.width))}x${String(Math.round(r.height))}`; });
          const conv = await ctx.newPage();
          const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
          await conv.close();
          const webp = Buffer.from(b64, 'base64');
          await writeFile(join(OUT, `${stem}-390-${scheme}.webp`), webp);
          console.log(`SHOT ${stem}-390-${scheme} css ${size} png ${String(png.byteLength)} webp ${String(webp.byteLength)} sideways ${String(scrolled)} pageErrors ${String(errors.length)} noise ${[...new Set(noise)].slice(0, 4).join(' | ').slice(0, 420)}${main === true ? '' : Number(size.split('x')[1]) > 560 ? ' TOO-TALL' : ''}${webp.byteLength > 115_000 ? ' WEBP-BIG' : ''}`);
          if (errors.length > 0) throw new Error(errors.slice(0, 6).join('\n'));
          if (scrolled) throw new Error('the page scrolls sideways');
        } finally { await ctx.close(); }
      }, 150_000);
});
