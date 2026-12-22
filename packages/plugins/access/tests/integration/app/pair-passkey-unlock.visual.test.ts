/**
 * S-11 IN A REAL BROWSER on a phone (390, light), over the pairing scene (`fixtures/pairing-scene.tsx`, fake data, the REAL
 * `StepUpGate` and unlock `StepUpDialog` with `&unlock=1`): right after "Passkey added" NO SECOND MODAL pops up. The unlock is
 * the next step on the same card ("Touch it once more to unlock this device." and its own button); pressing it unlocks, the card
 * says so, and the unlock answered the waiting request (the prompt never shows).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium, pageSettled } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-pair-unlock-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pairing-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the pairing scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body,#root{height:100%}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [{ name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' }] as const;

const open = async (variant: (typeof VARIANTS)[number], query: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(String(error)));
  tab.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}&motion=reduced&${query}`);
  return { context, tab, problems };
};

describe('after "Passkey added" the unlock is the next step on the same card (S-11)', () => {
  for (const variant of VARIANTS)
    it(`no second modal; the card says touch once more, Unlock unlocks, the prompt never shows (${variant.name})`, async () => {
      const { context, tab, problems } = await open(variant, 'offer=open&unlock=1');
      try {
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Connect', exact: true }).click();
        await tab.waitForSelector('[data-first-passkey-add]');
        // Before the passkey: the machine\'s refusal is waiting, and the card holds it, so there is no modal.
        await tab.waitForTimeout(300);
        expect(await tab.locator('[data-step-up-dialog]').count(), 'no modal over the offer').toBe(0);
        await tab.locator('[data-first-passkey-add]').click();
        await tab.waitForSelector('[data-passkey-unlock]');
        expect(await tab.locator('main').innerText()).toContain(
          'Passkey added. Touch it once more to unlock this device.',
        );
        // The moment that used to raise the second modal: leave it long enough for the gate to have shown it.
        await tab.waitForTimeout(600);
        expect(await tab.locator('[data-step-up-dialog]').count(), 'no second modal after Passkey added').toBe(0);
        expect(await tab.locator('[role="dialog"]').count()).toBe(0);
        // One primary on the card: Unlock is the way on, "Continue" stands back until it is done.
        // The frame's own buttons (O4): the primary slot is empty while Unlock is next, and Continue stands back as the quiet one.
        expect(await tab.locator('[data-step-next]').count(), 'no second primary while Unlock is next').toBe(0);
        expect(
          await tab.locator('[data-step-quiet]').innerText(),
          'Continue is the quiet answer while Unlock is next',
        ).toBe('Continue');
        await tab.locator('[data-passkey-unlock]').click();
        await tab.waitForSelector('[data-passkey-unlocked]');
        expect(
          await tab.locator('[data-step-next]').getAttribute('data-variant'),
          'Continue is the way on once unlocked',
        ).toBe('primary');
        expect(await tab.locator('[data-step-next]').innerText()).toBe('Continue');
        expect(await tab.locator('[data-step-quiet]').count(), 'the quiet Continue is gone').toBe(0);
        expect(await tab.locator('main').innerText()).toContain('Passkey added and this device is unlocked.');
        expect(
          await tab.evaluate(
            () => (window as never as { __pairScene: { unlocked: { count: number } } }).__pairScene.unlocked.count,
          ),
        ).toBe(1);
        await tab.waitForTimeout(400);
        expect(
          await tab.locator('[data-step-up-dialog]').count(),
          'the unlock answered the waiting request: no prompt',
        ).toBe(0);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          'no sideways overflow',
        ).toBeLessThanOrEqual(0);
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });
});
