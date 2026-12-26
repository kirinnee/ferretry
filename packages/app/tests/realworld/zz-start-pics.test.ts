/**
 * THROWAWAY (never committed to the PR branch): pictures of the /start stepper from the REAL built app, opened with no computer.
 * The browser runs with FY_BROWSER_LOOPBACK_ONLY=1: every address but loopback goes to a dead proxy, so the hosted relay is out of reach.
 * Run on a server after `bun run build` in packages/app (dist/) with FY_START_PICS_DIR=<dir> FY_START_PICS_SHA=<sha>.
 */
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '../support/browser/index.ts';

const DIST = join(import.meta.dir, '../../dist');
const OUT = process.env.FY_START_PICS_DIR ?? '/tmp/start-pics';
const SHA = (process.env.FY_START_PICS_SHA ?? 'nosha').slice(0, 10);
mkdirSync(OUT, { recursive: true });

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const headersFile = readFileSync(join(DIST, '_headers'), 'utf8');
const csp = /^\s*Content-Security-Policy: (.*)$/mu.exec(headersFile)?.[1] ?? '';

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

const fileFor = (pathname: string): string | null => {
  const clean = decodeURIComponent(pathname);
  for (const candidate of [join(DIST, clean), join(DIST, clean, 'index.html')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
};

beforeAll(async () => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      // the app's own `_redirects` (/start, /pair → the app document); everything else is a file, else the landing page
      const appPages = pathname === '/start' || pathname === '/pair' || pathname.startsWith('/app');
      const path = appPages ? join(DIST, 'app/index.html') : (fileFor(pathname) ?? join(DIST, 'index.html'));
      const type = TYPES[extname(path)] ?? 'application/octet-stream';
      const headers: Record<string, string> = { 'content-type': type, 'cache-control': 'no-store' };
      if (type === 'text/html' && csp !== '') headers['content-security-policy'] = csp;
      return new Response(Bun.file(path), { headers });
    },
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  await server?.stop(true);
});

interface Look {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
}
const LOOKS: readonly Look[] = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1280, height: 800, phone: false },
];
const MODES = ['light', 'dark'] as const;
const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

interface Scene {
  readonly name: string;
  readonly path: string;
  readonly state?: { step: string; computer: string; nix: boolean };
  readonly style?: string;
  readonly only?: '390' | '1280';
  readonly noScript?: boolean;
  readonly modes?: readonly ('light' | 'dark')[];
}
const SCENES: readonly Scene[] = [
  // THE FIRST LOOKED-AT PICTURE: step 2 on a phone, Ubuntu chosen
  { name: 'step2-install-ubuntu-phone', path: '/start?step=install', state: { step: 'install', computer: 'debian', nix: false }, only: '390' },
  { name: 'step1-computer', path: '/start' },
  { name: 'step2-install-ubuntu', path: '/start?step=install', state: { step: 'install', computer: 'debian', nix: false } },
  { name: 'step2-install-ubuntu-paint', path: '/start?step=install', state: { step: 'install', computer: 'debian', nix: false }, style: 'paint' },
  { name: 'step2-install-mac', path: '/start?step=install', state: { step: 'install', computer: 'mac', nix: false } },
  { name: 'step2-install-nix', path: '/start?step=install', state: { step: 'install', computer: 'fedora', nix: true } },
  { name: 'step3-start-nix', path: '/start?step=start', state: { step: 'start', computer: 'fedora', nix: true } },
  { name: 'step4-pair', path: '/start?step=pair', state: { step: 'pair', computer: 'debian', nix: false } },
  { name: 'pair-cold-with-quiet-button', path: '/pair' },
  { name: 'get-started-without-javascript', path: '/get-started/', noScript: true },
];

const themeRecord = (mode: string, style: string | undefined): string =>
  JSON.stringify({
    format: 1,
    value: { ...(style === undefined ? {} : { style, palette: 'watercolour' }), mode, textScale: 'default' },
  });

describe('pictures of /start', () => {
  for (const scene of SCENES)
    for (const look of LOOKS) {
      if (scene.only !== undefined && scene.only !== look.name) continue;
      for (const mode of scene.modes ?? MODES)
        test(`${scene.name} ${look.name} ${mode}`, async () => {
          const context = await browser.newContext({
            viewport: { width: look.width, height: look.height },
            deviceScaleFactor: 2,
            colorScheme: mode,
            serviceWorkers: 'block',
            javaScriptEnabled: scene.noScript !== true,
            ...(look.phone ? { userAgent: PHONE_UA, isMobile: true, hasTouch: true } : {}),
          });
          try {
            await context.addInitScript(
              ([theme, state, phone]) => {
                if (phone === 'yes' && !('share' in navigator)) Object.defineProperty(navigator, 'share', { value: async () => {} }); // an Android browser has Share
                try {
                  localStorage.setItem('fy:app:theme', theme);
                  if (state !== '') localStorage.setItem('fy.start.v1', state);
                } catch {
                  /* a browser with no storage */
                }
              },
              [themeRecord(mode, scene.style), scene.state === undefined ? '' : JSON.stringify({ v: 1, ...scene.state }), look.phone ? 'yes' : 'no'] as const,
            );
            const page = await context.newPage();
            await page.goto(`http://127.0.0.1:${server.port}${scene.path}`, { waitUntil: 'load' });
            if (scene.noScript !== true) {
              await page.waitForSelector('[data-start-step], [data-pairing-stage]', { timeout: 30_000 });
            }
            await page.waitForTimeout(900);
            await page.screenshot({
              path: join(OUT, `${SHA}-${scene.name}-${look.name}-${mode}.png`),
              fullPage: false,
            });
          } finally {
            await context.close();
          }
        }, 60_000);
    }
});
