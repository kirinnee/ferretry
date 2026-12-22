/**
 * Repository trust in a real browser over fake data (REG-W1c): the ask with its three scopes and the Settings list of what was
 * approved, at a phone and a laptop, light and dark. Nothing spills sideways and every control is touch-sized on a phone.
 *
 * Set `FY_MCP_TRUST_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MCP_TRUST_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-trust-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/mcp-trust-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the MCP trust scene did not build (${code}):\n${stderr}\n${stdout}`);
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
/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x theme. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport =>
    (['studio-light', 'studio-dark'] as const).map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value.endsWith('dark') ? 'dark' : 'light',
    })),
  ),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const valuesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);

describe('Repository trust (REG-W1c)', () => {
  for (const viewport of VIEWPORTS_RUN)
    for (const theme of valuesFor(viewport))
      for (const view of ['ask', 'ask-org', 'settings'] as const)
        it.concurrent(`${view === 'ask' ? 'the ask names the three scopes' : view === 'ask-org' ? 'an organization-covered repository offers this repository only, and a file-running server says it is good only here' : 'the list shows each approval’s scope'} (${viewport.name}, ${theme})`, async () => {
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
            const seen: string[] = [];
            tab.on('console', message => void seen.push(message.text()));
            tab.on('pageerror', error => void seen.push(String(error)));
            await tab.goto(`${origin}/?theme=${theme}&view=${view}`);
            if (view === 'ask-org') {
              await tab.locator('[data-mcp-approve="lint"]').click({ timeout: 8_000 });
              await tab.locator('[data-mcp-trust]').waitFor({ state: 'visible', timeout: 8_000 });
              expect(await tab.locator('[data-mcp-trust-scope]').count()).toBe(2);
              expect(await tab.locator('[data-mcp-trust-scope="org"]').isChecked()).toBe(true);
              expect(await tab.locator('[data-mcp-trust-place-only]').innerText()).toContain(
                'runs a program in this folder',
              );
              expect((await tab.locator('[data-mcp-trust]').innerText()).toLowerCase()).toContain(
                'this repository only',
              );
            } else if (view === 'ask') {
              await tab.locator('[data-mcp-approve="lint"]').click({ timeout: 8_000 });
              await tab.locator('[data-mcp-trust]').waitFor({ state: 'visible', timeout: 8_000 });
              expect(await tab.locator('[data-mcp-trust-scope]').count()).toBe(3);
              expect(await tab.locator('[data-mcp-trust-scope="repo"]').isChecked()).toBe(true);
              expect(await tab.locator('[data-mcp-trust-rides]').isChecked()).toBe(true);
              // A program that rides says it runs in an empty folder and does not see the project's files.
              expect(await tab.locator('[data-mcp-trust-neutral]').innerText()).toContain(
                'empty folder Ferretry keeps',
              );
              expect((await tab.locator('[data-mcp-trust]').innerText()).toLowerCase()).toContain(
                'default, not yet confirmed',
              );
            } else {
              await tab.locator('[data-mcp-trust-list]').waitFor({ state: 'visible', timeout: 8_000 });
              expect(await tab.locator('[data-mcp-trust-item]').count()).toBe(4);
              expect(await tab.locator('[data-mcp-trust-item="branch"]').innerText()).toContain(
                'only where you approved them',
              );
              expect(await tab.locator('[data-mcp-trust-state]').innerText()).toContain('Waiting for your confirm');
              expect(await tab.locator('[data-mcp-trust-place-only]').innerText()).toContain('serve-local');
            }
            await settled(tab);
            expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            if (viewport.phone)
              for (const height of await tab
                .locator('button')
                .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
                expect(height).toBeGreaterThanOrEqual(32);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${view}.png`), fullPage: true });
          } finally {
            await context.close();
          }
        });
});
