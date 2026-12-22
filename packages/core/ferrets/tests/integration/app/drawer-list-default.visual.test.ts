/**
 * A PHONE'S DRAWER NEVER GREETS THE OWNER WITH "No ferrets of yours" while the machine is full of ferrets, in a real browser
 * (`fixtures/drawer-list-scene.tsx`): the real list in a box shaped like the phone's drawer, on a machine page, over six
 * agent-born ferrets; no daemon.
 *
 * The owner's words: "the left side bar, when i open, i dont see any ferrets (on phone), but if i click find an go see
 * ferrets, i can see it". The kind a device lists is per device, so a new phone opened on Mine, which is empty when every
 * ferret was started by an agent. A device that never chose a kind now opens on All when Mine is empty; a device that chose
 * Mine and has none gets a one-tap "Show all N ferrets".
 *
 * Set `FY_DRAWER_LIST_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_DRAWER_LIST_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-drawer-list-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/drawer-list-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the drawer-list scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS_GRID = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(VARIANTS_GRID);

const open = async (variant: (typeof VARIANTS)[number], query: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}${query}`);
  // A list with no rows never draws one: wait a moment, shoot what is there, and let the checks say so.
  await tab.waitForSelector('[data-sbar-session]', { timeout: 3_000 }).catch(() => undefined);
  await tab.waitForSelector('[data-ferret-list]');
  return { tab, close: async () => await context.close() };
};

const shotOf = async (tab: Page, variant: (typeof VARIANTS)[number], name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${name}.png`) });
};

describe('the drawer list on a machine of agent-born ferrets', () => {
  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: a device that never chose a kind opens on All, with the live ferrets in their projects`, async () => {
      const { tab, close } = await open(variant, '');
      try {
        await shotOf(tab, variant, 'new-device');
        expect(await tab.locator('[data-sbar-filter="all"]').getAttribute('aria-pressed')).toBe('true');
        const rows = await tab
          .locator('[data-sbar-session]')
          .evaluateAll(nodes => nodes.map(n => n.getAttribute('data-sbar-session')));
        // The ended ones stay behind "Show stopped": four live agent-born ferrets are drawn.
        expect(rows.sort()).toEqual(['hadi-1', 'kai-1', 'piper-1', 'zoe-1']);
        expect(await tab.locator('body').innerText()).not.toContain('No ferrets of yours');
        const groups = await tab
          .locator('section.fy-sbar__group')
          .evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
        expect(groups.sort()).toEqual(['ferretry', 'ledger', 'notes']);
        const box = await tab.locator('[data-drawer-box]').boundingBox();
        for (const row of await tab.locator('[data-sbar-session]').all()) {
          const at = await row.boundingBox();
          expect(at?.height ?? 0).toBeGreaterThan(20);
          expect((at?.x ?? 0) + (at?.width ?? 0)).toBeLessThanOrEqual((box?.x ?? 0) + (box?.width ?? 0) + 1);
        }
      } finally {
        await close();
      }
    });
  }

  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: a device that chose Mine and has none gets "Show all", one tap away`, async () => {
      const { tab, close } = await open(variant, '&chosen=mine');
      try {
        await shotOf(tab, variant, 'chose-mine');
        expect(await tab.locator('[data-sbar-session]').count()).toBe(0);
        const button = tab.locator('[data-sbar-show-all]');
        expect((await button.innerText()).trim()).toBe('Show all 4 ferrets');
        await button.click();
        await tab.waitForSelector('[data-sbar-session]');
        expect(await tab.locator('[data-sbar-session]').count()).toBe(4);
        expect(await tab.locator('[data-sbar-show-all]').count()).toBe(0);
        await shotOf(tab, variant, 'after-show-all');
      } finally {
        await close();
      }
    });
  }
});
