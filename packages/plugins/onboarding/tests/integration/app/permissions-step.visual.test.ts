/**
 * THE ONBOARDING "PERMISSIONS" STEP in a real browser over fake data (`fixtures/permissions-step-scene.tsx`): ONE question, two plain
 * choices ("Let ferrets act without asking (recommended for your own machine)" chosen by default, "Ask me before risky actions"),
 * covering Claude Code and Codex together; Next is the only thing that writes. The page counter reads "Step 3 of 20" with a bar of 20
 * segments (the total is the same on every page of a run). No sideways scroll, every target at least 44px tall, at the Galaxy Fold's
 * 344 / 412 / 884 px as well as 390 and 1280.
 *
 * Set `FY_PERMISSIONS_STEP_SHOTS_DIR` to keep `<viewport>-<scheme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PERMISSIONS_STEP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-permissions-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/permissions-step-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '884-light', width: 884, height: 900, phone: false, scheme: 'light' },
  { name: '412-light', width: 412, height: 844, phone: true, scheme: 'light' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '344-light', width: 344, height: 760, phone: true, scheme: 'light' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant, query = '') => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}${query}`);
  await tab.waitForSelector('[data-permissions-defaults]');
  await tab.waitForTimeout(400);
  return { tab, problems, close: async () => await context.close() };
};

const shot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${name}.png`) });
};

const writes = (tab: Page) =>
  tab.evaluate(() => (window as unknown as { __writes: { path: string; text: string; etag?: string }[] }).__writes);

for (const variant of VARIANTS)
  describe(`the permissions step, ${variant.name}`, () => {
    it('one question, two plain choices, Skip chosen; nothing is written until Next', async () => {
      const { tab, problems, close } = await open(variant);
      try {
        const rows = tab.locator('[data-permissions-defaults] [role="radiogroup"] label');
        expect(await rows.count()).toBe(2);
        expect(await rows.nth(0).innerText()).toContain(
          'Let ferrets act without asking (recommended for your own machine)',
        );
        expect(await rows.nth(1).innerText()).toContain('Ask me before risky actions');
        expect(await tab.locator('[data-permissions-defaults] input[value="skip"]').isChecked()).toBe(true);
        for (const index of [0, 1])
          expect((await rows.nth(index).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        // The counter: "Step 3 of 20", a bar of 20 segments, the third lit.
        expect(await tab.locator('.fy-sp-progress__text').innerText()).toContain('Step 3 of 20');
        expect(await tab.locator('.fy-sp-progress__segment').count()).toBe(20);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        await shot(tab, variant, 'defaults');

        await rows.nth(1).click();
        expect(await tab.locator('[data-permissions-defaults] input[value="auto"]').isChecked()).toBe(true);
        expect(await writes(tab)).toEqual([]);
        await shot(tab, variant, 'ask');
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
  });

describe('Next writes only permissionMode, once per file that changed', () => {
  it('choosing "Ask me" sets Auto mode in both files and nothing else', async () => {
    const { tab, close } = await open(VARIANTS[0]);
    try {
      await tab.locator('[data-permissions-defaults] label', { hasText: 'Ask me before risky actions' }).click();
      await tab.locator('[data-step-next]').click();
      await tab.waitForFunction(() => (window as unknown as { __writes: unknown[] }).__writes.length === 2);
      expect(await writes(tab)).toEqual([
        { path: 'harness-claude-code.yaml', text: 'binary: /fake/bin/claude\npermissionMode: auto\n', etag: 'e1' },
        { path: 'harness-codex.yaml', text: 'binary: /fake/bin/codex\npermissionMode: auto\n', etag: 'e1' },
      ]);
    } finally {
      await close();
    }
  });

  it('a file already on Auto starts with "Ask me" chosen', async () => {
    const { tab, close } = await open(VARIANTS[0], '&claude=auto');
    try {
      expect(await tab.locator('[data-permissions-defaults] input[value="auto"]').isChecked()).toBe(true);
      await shot(tab, VARIANTS[0], 'claude-auto');
    } finally {
      await close();
    }
  });

  it('only Codex picked: the page covers Codex alone', async () => {
    const { tab, close } = await open(VARIANTS[0], '&only=codex');
    try {
      expect(await tab.locator('[data-permissions-defaults]').innerText()).toContain('Codex:');
      expect(await tab.locator('[data-permissions-defaults]').innerText()).not.toContain('Claude Code');
    } finally {
      await close();
    }
  });
});
