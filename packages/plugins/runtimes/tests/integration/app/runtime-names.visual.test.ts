/**
 * EVERY RUNTIME HAS ONE NAME, in a real browser over fake data (`fixtures/runtime-names-scene.tsx`, invented people): two Claude logins
 * that read alike are "Claude" and "Claude 2", a Codex login is "ChatGPT", a key is its provider, and nothing says how anyone signed in.
 * The first Claude login is signed out: that is a state beside its name, never part of it. Settings › Runtimes and New ferret, at 390 and
 * 1280, light and dark. Pictures go to FY_PICTURES when it is set.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-runtime-names-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/runtime-names-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the runtime names scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname.startsWith('/v1/')) return Response.json({ ok: true });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1280, height: 800, phone: false },
] as const;

for (const scene of ['list', 'start'] as const)
  for (const viewport of VIEWPORTS)
    for (const theme of ['light', 'dark'] as const)
      it(`says one name per runtime: ${scene}, ${viewport.name}, ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          colorScheme: theme,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const errors: string[] = [];
        tab.on('pageerror', error => errors.push(error.message));
        tab.on('console', message => message.type() === 'error' && errors.push(message.text()));
        try {
          await tab.goto(`${origin}/?scene=${scene}&theme=studio-${theme}`);
          await tab
            .waitForSelector(scene === 'list' ? '[data-runtime-row]' : '[data-runtime-tile]', { timeout: 15_000 })
            .catch(async (cause: unknown) => {
              const body = (
                await tab
                  .locator('body')
                  .innerText()
                  .catch(() => '')
              ).slice(0, 600);
              throw new Error(
                `the scene drew no rows (${errors.join(' | ')}): ${body} :: ${String(cause).slice(0, 80)}`,
              );
            });
          await tab.waitForTimeout(400);
          const text = (await tab.locator('body').innerText()).replace(/\s+/gu, ' ');
          // Names only, never how anyone signed in.
          expect(text).not.toMatch(
            /signed in on this machine|Claude\.ai sign-in|ChatGPT sign-in|Claude Code login|Codex login/u,
          );
          expect(text).toContain('Claude 2');
          expect(text).toContain('ChatGPT');
          if (scene === 'list') expect(text).toContain('GLM / Z.ai');
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
          ).toBe(false);
          const out = process.env.FY_PICTURES;
          if (out !== undefined && out !== '') {
            await mkdir(out, { recursive: true });
            await tab.screenshot({
              path: join(out, `runtime-names-${scene}-${viewport.name}-${theme}.png`),
              fullPage: true,
            });
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
