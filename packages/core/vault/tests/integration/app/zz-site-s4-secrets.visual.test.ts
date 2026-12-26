/** THROWAWAY (website pictures): segment 4, the real secrets list. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { shoot } from './zz-site-s4-shoot.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s4v-'));
  await mkdir(OUT, { recursive: true });
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-site-s4-secrets-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })) });
}, 300_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

describe('segment 4 secrets', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`secrets ${scheme}`, async () => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
      try {
        const page = await ctx.newPage();
        const errors: string[] = []; page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await page.goto(`${server?.url.origin}/?theme=studio-${scheme}`);
        await page.waitForSelector('[data-testid="secrets-card"]');
        await page.waitForTimeout(500);
        console.log(`SECRETS ${scheme} card ${JSON.stringify(await page.locator('[data-testid="secrets-card"]').boundingBox())} list ${JSON.stringify(await page.locator('ul[aria-label="Stored secrets"]').boundingBox())} errors ${errors.length} ${errors.join(' | ').slice(0, 300)}`);
        await shoot(ctx, page.locator('[data-testid="secrets-card"]'), OUT, `cand-secrets-card-390-${scheme}`);
        await shoot(ctx, page.locator('ul[aria-label="Stored secrets"]'), OUT, `s4-feat5-secrets-390-${scheme}`);
      } finally { await ctx.close(); }
    }, 120_000);
});
