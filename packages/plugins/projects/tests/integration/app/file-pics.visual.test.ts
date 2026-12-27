/** THROWAWAY: the project file reader in real Chrome, 390 and 1280, light and dark; asserts the walk and saves the pictures. */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const packageRoot = import.meta.dir;
const OUT = process.env.FY_FILEPICS_DIR ?? '/tmp/filepics';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-file-pics-'));
  await mkdir(OUT, { recursive: true });
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/file-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const SIZES = { phone: { width: 390, height: 844 }, desk: { width: 1280, height: 720 } } as const;

for (const mode of ['light', 'dark'] as const)
  for (const [size, viewport] of Object.entries(SIZES))
    describe(`${size} ${mode}`, () => {
      it('walks list, file, marks, Ask, Back, reload, long file, private file', async () => {
        const context = await browser.newContext({
          viewport,
          colorScheme: mode,
          deviceScaleFactor: 1,
          ...(size === 'phone' ? { hasTouch: true, isMobile: true } : {}),
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const errors: string[] = [];
        tab.on('pageerror', error => errors.push(error.message));
        tab.on('console', message => {
          if (message.type() === 'error') errors.push(message.text());
        });
        const shot = async (name: string) => await tab.screenshot({ path: `${OUT}/${size}-${mode}-${name}.png` });
        const noSideways = async () =>
          expect(await tab.evaluate(width => document.documentElement.scrollWidth <= width + 1, viewport.width), 'no sideways scroll').toBe(true);
        const theme = `studio-${mode}`;
        try {
          await tab.goto(`${origin}/?theme=${theme}&tab=files`);
          await tab.waitForSelector('[data-finder-row]', { timeout: 20_000 });
          await shot('1-list');
          await noSideways();
          // A press on a file opens it in this same tab.
          await tab.click('[data-finder-row="argon/lib/long.ts"]');
          await tab.waitForSelector('[data-file-reader]', { timeout: 20_000 });
          expect(tab.url()).toContain('file=argon%2Flib%2Flong.ts');
          await tab.waitForSelector('text=row160');
          await shot('2-long-file');
          await noSideways();
          // Lines named in the address are marked (there is no form: text is marked by selecting it).
          await tab.goto(`${origin}/?theme=${theme}&tab=files&file=argon%2Flib%2Flong.ts&lines=2-3`);
          await tab.waitForSelector('[data-file-reader]', { timeout: 20_000 });
          await tab.waitForSelector('text=row160');
          expect(await tab.$('[data-file-reader-mark]')).toBeNull();
          const headRows = await tab.$$eval('[data-file-reader-head] > *', nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return (box.top + box.bottom) / 2; }));
          await shot('3-marked');
          expect(Math.max(...headRows) - Math.min(...headRows), "the head is one row (centres within 4 px)").toBeLessThanOrEqual(4);
          // Ask opens a list.
          await tab.click('[data-ask-ferret] button[aria-haspopup="menu"]');
          await tab.waitForSelector('[role="menu"]');
          const rows = await tab.$$eval('[role="menuitem"]', nodes => nodes.map(node => node.textContent));
          expect(rows.at(-1)).toBe('A new ferret');
          expect(rows[0]).toContain('hayden');
          expect(rows.join('|')).toContain('Rests');
          await shot('4-ask-menu');
          await noSideways();
          // Escape closes it.
          await tab.keyboard.press('Escape');
          await tab.waitForFunction(() => document.querySelector('[role="menu"]') === null);
          // Choosing a ferret keeps the words for its box and opens its chat (the scene has no chat: the address is what counts).
          await tab.click('[data-ask-ferret] button[aria-haspopup="menu"]');
          await tab.click('[data-menu-key="f1"]');
          const kept = await tab.evaluate(() => (window as unknown as { __kept: unknown[] }).__kept);
          expect(kept).toEqual([['f1', expect.stringContaining('argon/lib/long.ts:2-3\n\n> export const row2')]]);
          // Back to the list, and a reload of an open file keeps it.
          await tab.goto(`${origin}/?theme=${theme}&tab=files&file=README.md`);
          await tab.waitForSelector('[data-file-reader]', { timeout: 20_000 });
          await tab.reload();
          await tab.waitForSelector('text=A small project');
          await shot('5-reloaded');
          await tab.click('[data-project-file-back]');
          await tab.waitForSelector('[data-finder-row]');
          expect(tab.url()).not.toContain('file=');
          // A private file and a private folder say so in plain words.
          await tab.goto(`${origin}/?theme=${theme}&tab=files&file=config%2Fprivate.pem`);
          await tab.waitForSelector('text=holds keys or a sign-in');
          await shot('6-private-file');
          await tab.goto(`${origin}/?theme=${theme}&tab=files&file=secrets%2Fkeys.txt`);
          await tab.waitForSelector('text=This folder is private');
          expect(errors, 'no console error').toEqual([]);
        } finally {
          await context.close();
        }
      });
    });
