/**
 * What the MCP sign-in sheet says when the pasted address is not the callback (owner report 2026-12-20, Mobbin): the
 * provider's or the server's own page, a provider that refuses the return address, and the paste way. The REAL sheet,
 * the REAL daemon sentence (`checkCallback`), at a phone and a laptop, light and dark; the address itself is never shown
 * back, and nothing spills sideways.
 *
 * Set `FY_MCP_SIGN_IN_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MCP_SIGN_IN_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-sign-in-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sign-in-refusal-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the sign-in scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(built.css, 'utf8');
  const js = await readFile(built.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 900, phone: true },
] as const;

const PASTED = 'scene-secret-value';
const VIEWS = {
  'provider-page': {
    pasted: `https://mobbin.com/oauth/consent?authorization_id=${PASTED}`,
    says: 'This is mobbin.com’s page, not the address Ferretry waits for. Finish signing in there; when it says done, it sends you back to Ferretry by itself.',
  },
  'provider-refused': {
    pasted: `https://ferretry.example.test/oauth/mcp-callback/1595b87d44f2e151?error=unauthorized_client&state=scene-state&error_description=${PASTED}`,
    says: 'ujasntkfphywizsdaapi.supabase.co does not let Ferretry sign in from this app address. Choose “Use the paste method instead” on this sheet to sign in through an address on this computer.',
  },
  'local-pwa-refused': {
    pasted: `http://localhost:4173/oauth/mcp-callback/1595b87d44f2e151?error=unauthorized_client&state=scene-state&error_description=${PASTED}`,
    says: 'ujasntkfphywizsdaapi.supabase.co does not let Ferretry sign in from this app address. Choose “Use the paste method instead” on this sheet to sign in through an address on this computer.',
  },
  'paste-way': {
    pasted: `https://mobbin.com/login?next=${PASTED}`,
    says: 'This is mobbin.com’s page, not the address Ferretry waits for. Finish signing in there; the page it ends on will fail to load — paste that page’s address here.',
  },
  'paste-way-refused': {
    pasted: `http://localhost:49152/callback?error=unauthorized_client&state=scene-state&error_description=${PASTED}`,
    says: 'ujasntkfphywizsdaapi.supabase.co does not let Ferretry sign in from an address on this computer either, so Ferretry cannot sign in to it.',
  },
} as const;

describe('MCP sign-in: an address that is not the callback', () => {
  // Every view runs; the width x theme grid is sampled (phone-light, desktop-dark) unless FY_VISUAL_GRID=full.
  for (const { viewport, theme } of cells(
    VIEWPORTS.flatMap(viewport =>
      (['studio-light', 'studio-dark'] as const).map(theme => ({
        viewport,
        theme,
        width: viewport.width,
        scheme: theme === 'studio-dark' ? 'dark' : 'light',
      })),
    ),
  ))
    for (const [view, { pasted, says }] of Object.entries(VIEWS))
      it.concurrent(`${view} says whose page it is and what to do (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}&view=${view}`);
          if (!view.startsWith('paste-way'))
            await tab.locator('[data-mcp-sign-in-paste-disclosure] summary').click({ timeout: 8_000 });
          await tab.locator('textarea[name="mcp-sign-in-address"]').fill(pasted);
          await tab.locator('[data-mcp-sign-in-paste] button[type="submit"]').click();
          const refusal = tab.locator('[data-mcp-sign-in-refusal]');
          await refusal.waitFor({ state: 'visible', timeout: 8_000 });
          expect((await refusal.innerText()).trim()).toBe(says);
          expect(await tab.locator('body').innerText()).not.toContain(PASTED);
          await refusal.scrollIntoViewIfNeeded();
          await settled(tab);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${view}.png`), fullPage: true });
        } finally {
          await context.close();
        }
      });
});
