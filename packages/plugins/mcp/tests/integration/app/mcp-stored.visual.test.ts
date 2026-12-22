/**
 * "Stored, not on" on Settings › MCP servers, in a real browser over fake data, at a phone and a desktop, light and dark:
 * the row, the command in full with who gets it, the sentence afterwards, and a link that names a server. The page is the
 * theme's own colour, nothing is wider than the screen, and every control of the block is at least 44 px tall.
 *
 * Set `FY_MCP_STORED_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_MCP_STORED_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-stored-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/mcp-stored-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the stored-server scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '1280', width: 1_280, height: 800, phone: false },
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

/** What every picture must hold: the theme's page, nothing off the side, full-size controls. */
const checkScreen = async (tab: Page): Promise<void> => {
  const found = await tab.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--bg)';
    document.body.append(probe);
    const theme = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const controls = [...document.querySelectorAll('[data-mcp-stored] button, [data-mcp-stored] label')];
    return {
      theme,
      page: getComputedStyle(document.body).backgroundColor,
      fits: document.documentElement.scrollWidth <= window.innerWidth,
      short: controls
        .map(node => ({ said: node.textContent ?? '', height: node.getBoundingClientRect().height }))
        .filter(control => control.height > 0 && control.height < 44),
    };
  });
  expect(found.page).toBe(found.theme);
  expect(found.fits).toBe(true);
  expect(found.short).toEqual([]);
};

describe('Settings › MCP servers: stored, not on', () => {
  for (const viewport of VIEWPORTS_RUN)
    for (const theme of valuesFor(viewport))
      it.concurrent(`always loads a server's tools where the harness can, and names the one that cannot (${viewport.name}, ${theme})`, async () => {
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
          await tab.goto(`${origin}/?theme=${theme}`);
          const rows = tab.locator('[data-context-mcp="wiki"]');
          await rows.first().waitFor({ state: 'visible' });
          const pin = rows.first().locator('[data-mcp-pin] input');
          expect(await rows.count()).toBe(3);
          expect(await pin.isChecked()).toBe(false);
          expect(await rows.nth(2).locator('[data-mcp-pin-unsupported]').innerText()).toContain('cannot always load');
          expect(await rows.nth(2).locator('[data-mcp-pin] input').count()).toBe(0);
          expect(
            (await pin.evaluate(node => node.parentElement?.getBoundingClientRect().height)) ?? 0,
          ).toBeGreaterThanOrEqual(44);
          await rows.first().scrollIntoViewIfNeeded();
          await settled(tab);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-5-always-off.png`) });

          await pin.check();
          await tab.waitForFunction(
            () =>
              document.querySelector<HTMLInputElement>('[data-context-mcp="wiki"] [data-mcp-pin] input')?.disabled ===
              false,
          );
          expect(await pin.isChecked()).toBe(true);
          await settled(tab);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-6-always-on.png`) });
        } finally {
          await context.close();
        }
      });

  for (const viewport of VIEWPORTS_RUN)
    for (const theme of valuesFor(viewport))
      it.concurrent(`shows it, asks who, and says when (${viewport.name}, ${theme})`, async () => {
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
        const shot = async (name: string): Promise<void> => {
          await checkScreen(tab);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${name}.png`) });
        };
        try {
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-mcp-stored-row="issue-tracker"]').waitFor({ state: 'visible' });
          await settled(tab);
          await shot('1-stored');

          await tab.locator('[data-mcp-turn-on="issue-tracker"]').click();
          const row = tab.locator('[data-mcp-stored-row="issue-tracker"]');
          expect(await row.innerText()).toContain('@example/issue-tracker-mcp --project storefront');
          await row.getByText('Some profiles').click();
          await row.getByText('work', { exact: true }).click();
          expect(await row.getByRole('radio', { name: 'Some profiles' }).getAttribute('aria-checked')).toBe('true');
          // The switch fades to its new side: the picture is of where it lands.
          await settled(tab);
          await shot('2-who');

          await row.getByText('Every ferret').click();
          await row.getByRole('button', { name: 'Turn on', exact: true }).click();
          await tab.locator('[data-mcp-stored] [role="status"]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-mcp-stored] [role="status"]').innerText()).toBe(
            'issue-tracker is on for every ferret. Running ferrets get it at their next start.',
          );
          await shot('3-on');

          await tab.goto(`${origin}/?theme=${theme}&stored=issue-tracker`);
          await tab.locator('[data-mcp-stored-row="issue-tracker"][data-linked]').waitFor({ state: 'visible' });
          await settled(tab);
          expect(await tab.locator('[data-mcp-stored] code').count()).toBe(0);
          await shot('4-linked');
        } finally {
          await context.close();
        }
      });
});
