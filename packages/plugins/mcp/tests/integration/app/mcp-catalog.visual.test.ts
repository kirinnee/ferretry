/**
 * The merged catalog's rows on a ferret's MCP servers panel, in a real browser over fake data (REG-W1)
 * Origin chip, both switches, a hidden-by-repo reason and an approval waiting, at a phone and a laptop, light and dark.
 *
 * Set `FY_MCP_CATALOG_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MCP_CATALOG_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-catalog-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/mcp-catalog-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the MCP scene did not build (${code}):\n${stderr}\n${stdout}`);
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

describe('A ferret’s MCP servers panel: the merged catalog’s rows (REG-W1)', () => {
  for (const viewport of VIEWPORTS_RUN)
    for (const theme of valuesFor(viewport))
      it(`shows each row’s origin, its switches and why a hidden one is off (${viewport.name}, ${theme})`, async () => {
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
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab
            .locator('[data-mcp-row="grafana"]')
            .waitFor({ state: 'visible', timeout: 8_000 })
            .catch(async () => {
              throw new Error(
                `no grafana row; page says: ${(await tab.locator('body').innerHTML()).slice(0, 900)} | ${seen.join(' | ').slice(0, 2500)}`,
              );
            });
          await settled(tab);
          expect(await tab.locator('[data-mcp-row="grafana"] [data-mcp-scope-chip]').innerText()).toBe('repo: infra');
          expect(await tab.locator('[data-mcp-row="old-grafana"]').innerText()).toContain('hidden by repo: infra');
          expect(await tab.locator('[data-mcp-row="aws"] [data-mcp-switch="project"]').innerText()).toBe(
            'Project: off',
          );
          expect(await tab.locator('[data-mcp-row="lint"] [data-mcp-approve]').count()).toBe(1);
          // Nothing spills sideways, and every control is at least the touch size on a phone.
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (viewport.phone)
            for (const box of await tab
              .locator('[data-mcp-switch], [data-mcp-approve]')
              .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
              expect(box).toBeGreaterThanOrEqual(32);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-catalog.png`), fullPage: true });
        } finally {
          await context.close();
        }
      });
});
