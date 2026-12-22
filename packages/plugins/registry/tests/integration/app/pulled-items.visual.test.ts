/** Pulled items in a real browser: phone and laptop, light and dark. Pictures go to FY_RG16_SHOTS_DIR when it is set. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let directory = '';
const shots = process.env.FY_RG16_SHOTS_DIR ?? '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'registry-pulled-items-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pulled-items-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, rc] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (rc !== 0) throw new Error(`pulled-items scene did not build: ${err}`);
  const assets = JSON.parse(out.trim().split('\n').at(-1) ?? '{}') as { css: string; js: string };
  const css = await readFile(assets.css, 'utf8');
  const js = await readFile(assets.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return path === '/'
        ? new Response(page, { headers: { 'content-type': 'text/html' } })
        : new Response('not here', { status: 404 });
    },
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Scene {
  readonly name: string;
  readonly scene: string;
  /** Waits for the state, drives it, and checks what a person reads. */
  readonly run: (tab: Page) => Promise<void>;
}

const text = async (tab: Page, selector: string): Promise<string> =>
  (await tab.locator(selector).first().textContent()) ?? '';

const SCENES: readonly Scene[] = [
  {
    name: 'withdrawn-row',
    scene: 'row',
    run: async tab => {
      await tab.waitForSelector('[data-withdrawn-banner]');
      expect(await text(tab, '[data-withdrawn-banner-text]')).toBe(
        'pdf-merge was withdrawn by the publisher. It keeps working but gets no updates.',
      );
    },
  },
  {
    name: 'withdrawn-row-parked',
    scene: 'row-parked',
    run: async tab => {
      await tab.waitForSelector('[data-withdrawn-banner]');
      expect(await text(tab, '[data-withdrawn-banner-text]')).toBe(
        'pdf-merge was withdrawn by the publisher. Its code plugin is parked: it is stopped and gets no updates.',
      );
    },
  },
  {
    name: 'withdrawn-row-confirm',
    scene: 'row',
    run: async tab => {
      await tab.locator('[data-withdrawn-banner-remove]').click();
      await tab.waitForSelector('[data-registry-remove-confirm]');
      expect(await text(tab, '[data-registry-remove-confirm]')).toContain('Uninstall pdf-merge from');
    },
  },
  {
    name: 'publisher-card',
    scene: 'card',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-pulls]');
      await tab.waitForSelector('[data-publisher-block-toggle]');
      expect(await text(tab, '[data-shared-withdrawn-installed]')).toContain(
        'pdf-merge was withdrawn by the publisher',
      );
      expect(await text(tab, '[data-publisher-remove-all]')).toContain('Remove everything from it');
      expect(await text(tab, '[data-publisher-scope]')).toBe(
        'This covers only the machines this browser is paired with: My laptop.',
      );
    },
  },
  {
    name: 'publisher-card-unchecked',
    scene: 'unchecked',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-unchecked]');
      expect(await text(tab, '[data-publisher-unchecked]')).toBe(
        'Could not check Box, so what it holds is not listed here.',
      );
    },
  },
  {
    name: 'block-partial',
    scene: 'partial',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-block-toggle]');
      await tab.locator('[data-publisher-block-toggle]').click();
      await tab.waitForSelector('[data-publisher-block-outcomes]');
      expect(await text(tab, '[data-publisher-block-outcomes]')).toContain('Could not block on Box');
      expect(await text(tab, '[data-publisher-block-toggle]')).toContain('Finish blocking');
    },
  },
  {
    name: 'block-incomplete',
    scene: 'incomplete',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-block-toggle]');
      await tab.locator('[data-publisher-block-toggle]').click();
      await tab.waitForSelector('[data-publisher-block-incomplete]');
      expect(await text(tab, '[data-publisher-block-incomplete]')).toContain('Not fully blocked on Box: 2 plugins');
      expect(await text(tab, '[data-publisher-block-toggle]')).toContain('Finish blocking');
    },
  },
  {
    name: 'remove-everything-confirm',
    scene: 'card',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-remove-all]');
      await tab.locator('[data-publisher-remove-all]').click();
      await tab.waitForSelector('[data-publisher-remove-all-confirm]');
      expect(await tab.locator('[data-publisher-remove-all-item]').count()).toBe(3);
    },
  },
  {
    name: 'remove-everything-done',
    scene: 'card',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-remove-all]');
      await tab.locator('[data-publisher-remove-all]').click();
      await tab.locator('[data-publisher-remove-all-yes]').click();
      await tab.waitForSelector('[data-publisher-remove-all-done]');
      expect(await text(tab, '[data-publisher-remove-all-done]')).toContain('Removed 3 items from kirin-box.');
      expect(await text(tab, '[data-publisher-remove-all-done]')).toContain('acme.json was edited');
    },
  },
  {
    name: 'blocked',
    scene: 'blocked',
    run: async tab => {
      await tab.waitForSelector('[data-publisher-blocked]');
      expect(await text(tab, '[data-publisher-blocked]')).toBe('Plugins from kirin-box are blocked on this machine.');
      expect(await text(tab, '[data-publisher-unblock]')).toContain('Unblock this publisher');
    },
  },
  {
    name: 'stopped-answering',
    scene: 'stopped',
    run: async tab => {
      await tab.waitForSelector('[data-saved-copy-status]');
      expect(await text(tab, '[data-saved-copy-status]')).toMatch(
        /^kirin-box has not answered since .+\. Your copies keep working\.$/u,
      );
    },
  },
];

const GRID = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode })));
// Every scene runs; the width x scheme grid is sampled (phone-light, desktop-dark) unless FY_VISUAL_GRID=full.
const CELLS = cells(GRID);
describe('pulled items in a browser', () => {
  for (const one of SCENES)
    for (const { width, mode } of CELLS)
      it.concurrent(`${one.name}: ${width}px ${mode}`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          timezoneId: 'America/Los_Angeles',
          locale: 'en-US',
          colorScheme: mode,
          reducedMotion: 'reduce',
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${server?.url.origin}/?scene=${one.scene}&mode=${mode}`);
          await one.run(tab);
          if (shots !== '')
            await tab.screenshot({ path: join(shots, `${one.name}-${width}-${mode}.png`), fullPage: true });
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        } finally {
          await context.close();
        }
      }, 60_000);
});
