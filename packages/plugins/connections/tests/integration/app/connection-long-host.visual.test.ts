/**
 * A LONG TUNNEL HOSTNAME BREAKS INSIDE THE CONNECTION CARD, in a real browser over fake data
 * (`fixtures/long-host-scene.tsx`): the hostname has no break point of its own, so at a phone (390), a Fold (884)
 * and a desktop (1280), and at enlarged text, the status line must wrap and nothing may leave the card or the screen.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-connection-long-host-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/long-host-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the long host scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '884', width: 884, height: 900, phone: false },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;
const TEXT_SIZES = [
  { name: 'normal', size: '' },
  { name: 'enlarged', size: '150%' },
] as const;

describe('a long tunnel hostname on the Connection card', () => {
  for (const viewport of VIEWPORTS) {
    for (const text of TEXT_SIZES) {
      it(`stays inside the card (${viewport.name}, ${text.name} text)`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?text=${text.size}`);
          const status = tab.locator('[data-connection-status]');
          await status.waitFor({ state: 'visible' });
          expect(await status.innerText()).toContain('egvpbmmijxzmrri7.ferretry.stream');
          const card = await tab.locator('[data-active-carrier]').boundingBox();
          const line = await status.boundingBox();
          expect(card).not.toBeNull();
          expect(line).not.toBeNull();
          // Nothing leaves the card on the right, and nothing leaves the screen.
          expect((line?.x ?? 0) + (line?.width ?? 0)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0) + 0.5);
          // The hostname itself (the muted span) ends inside the card, which a box wider than its text would hide.
          const spanRight = await status.evaluate(element => {
            const span = element.querySelector('span');
            const range = document.createRange();
            if (span === null) return Number.POSITIVE_INFINITY;
            range.selectNodeContents(span);
            return Math.max(...Array.from(range.getClientRects(), rect => rect.right));
          });
          expect(spanRight).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0) + 0.5);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        } finally {
          await context.close();
        }
      });
    }
  }
});
