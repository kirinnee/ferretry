/**
 * The hosted callback page when the provider refuses Ferretry's app address and no Ferretry sheet can hear the page (an
 * installed app opening a separate browser): the REAL page and script, served as the site serves them, at a phone and a
 * laptop, light and dark. It says, in static words, to go back to the sheet and choose "Use the paste method instead";
 * the code, state and the provider's words are nowhere on it, and its address bar is wiped.
 *
 * Set `FY_MCP_SIGN_IN_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const publicDir = join(import.meta.dir, '../../../../../app/public');
const shotsDir = process.env.FY_MCP_SIGN_IN_SHOTS_DIR ?? '';

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/oauth/mcp-callback.js')
        return new Response(Bun.file(join(publicDir, 'oauth/mcp-callback.js')), {
          headers: { 'content-type': 'text/javascript' },
        });
      if (pathname.startsWith('/oauth/mcp-callback'))
        return new Response(Bun.file(join(publicDir, 'oauth/mcp-callback/index.html')), {
          headers: { 'content-type': 'text/html' },
        });
      return new Response('', { status: 204 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
});

afterAll(() => {
  server?.stop(true);
});

const SECRET = 'scene-secret-value';
const SAYS =
  'The provider does not let Ferretry sign in from this app address. Go back to the Ferretry sheet and choose “Use the paste method instead”.';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 900, phone: true },
] as const;

/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ viewport, scheme, width: viewport.width })),
  ),
);

describe('MCP callback page: the provider refused the app address and no sheet answers', () => {
  for (const { viewport, scheme } of CELLS)
    it.concurrent(`says to use the paste method on the page itself (${viewport.name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
        colorScheme: scheme,
      });
      const tab = await context.newPage();
      try {
        await tab.goto(
          `${server?.url.origin ?? ''}/oauth/mcp-callback/1595b87d44f2e151?error=unauthorized_client&error_description=${SECRET}&state=${SECRET}`,
        );
        await tab.waitForFunction(expected => document.getElementById('message')?.textContent === expected, SAYS, {
          timeout: 12_000,
        });
        const body = await tab.locator('body').innerText();
        expect(body).not.toContain(SECRET);
        expect(tab.url()).not.toContain(SECRET);
        expect(await tab.locator('#copy').isVisible()).toBe(false);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (shotsDir !== '')
          await tab.screenshot({
            path: join(shotsDir, `${viewport.name}-${scheme}-callback-page.png`),
            fullPage: true,
          });
      } finally {
        await context.close();
      }
    });
});
