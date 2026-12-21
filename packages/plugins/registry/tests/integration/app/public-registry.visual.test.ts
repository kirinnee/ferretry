/** The public owner sheet and online guest store in a real browser, on both sizes and themes. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { databaseName } from '@ferretry/app';
import { crypto, newIdentity, signedFile, skillItem } from '../../unit/app/support/registry-files.ts';
import { signRegistryManifest } from '../../support/registry-crypto.ts';

const shots = process.env.FY_PUBLIC_REGISTRY_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'registry-public-scenes-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/public-registry-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`public registry scene did not build: ${stderr}`);
  const assets = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(assets.css, 'utf8'), readFile(assets.js, 'utf8')]);
  const identity = await newIdentity();
  const file = await signedFile(identity, [skillItem(identity.daemonId)]);
  const signed = await signRegistryManifest(crypto, identity, {
    ...file.signedManifest.manifest,
    visibility: 'public',
  });
  const empty = await signRegistryManifest(crypto, identity, {
    ...file.signedManifest.manifest,
    visibility: 'public',
    items: [],
  });
  if (!signed.ok || !empty.ok) throw new Error('could not sign public scene');
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/seed')
        return Response.json({
          ...file,
          signedManifest: url.searchParams.get('empty') === '1' ? empty.value : signed.value,
          items: url.searchParams.get('empty') === '1' ? [] : file.items,
        });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

async function capture(tab: Page, name: string): Promise<void> {
  await tab.evaluate(async () => {
    await document.fonts.ready;
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().endTime === Infinity) animation.pause();
      else animation.finish();
    }
  });
  expect(
    await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${name}: no sideways scroll`,
  ).toBe(true);
  for (const action of await tab
    .locator(
      '[data-public-confirm], [data-public-copy], [data-public-follow], [data-public-item], [data-public-again], [data-public-control] button',
    )
    .all()) {
    const box = await action.boundingBox();
    expect(box !== null && box.height >= 44 && box.width >= 44, `${name}: touch target`).toBe(true);
  }
  if (shots !== '') await tab.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe('public registry app', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}: publish, browse, follow and review`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          colorScheme: mode,
          reducedMotion: 'reduce',
          timezoneId: 'America/Los_Angeles',
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', route =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
          );
          const tab = await context.newPage();
          const errors: string[] = [];
          tab.on('pageerror', error => errors.push(error.message));
          const name = `${width}-${mode}`;
          const open = async (screen: string, state = '') => {
            await tab.goto(`${origin}/?mode=${mode}&screen=${screen}&state=${state}`);
          };
          await open('owner');
          await tab.locator('[data-public-control]').waitFor();
          await capture(tab, `${name}-owner-members`);
          await tab.locator('[data-public-control] button').click();
          await tab.locator('[data-public-confirm]').waitFor();
          await capture(tab, `${name}-publish-confirm`);
          await tab.locator('[data-public-confirm]').click();
          await tab.locator('[data-public-link]').waitFor();
          await capture(tab, `${name}-public-link`);
          await tab.locator('[data-public-copy]').click();
          await tab.getByRole('button', { name: 'Copied', exact: true }).waitFor();
          await capture(tab, `${name}-link-copied`);
          await open('owner', 'public');
          await tab.locator('[data-public-chip]').waitFor();
          await capture(tab, `${name}-owner-public`);
          await tab.locator('[data-registry-open]').click();
          await tab.locator('[data-registry-detail] [data-public-chip]').waitFor();
          await capture(tab, `${name}-owner-public-detail`);
          await tab.locator('[data-registry-back]').click();
          await tab.locator('[data-public-control] button').click();
          await tab.getByRole('button', { name: 'Make public…', exact: true }).waitFor();
          await capture(tab, `${name}-public-stopped`);
          await open('sheet', 'publish-failed');
          await tab.locator('[data-public-confirm]').click();
          await tab.getByRole('alert').waitFor();
          await capture(tab, `${name}-publish-failed`);
          await open('owner', 'stop-failed');
          await tab.locator('[data-public-control] button').click();
          await tab.getByRole('alert').waitFor();
          await capture(tab, `${name}-stop-failed`);
          await open('sheet', 'copy-failed');
          await tab.locator('[data-public-confirm]').click();
          await tab.locator('[data-public-copy]').click();
          await tab.getByRole('alert').waitFor();
          await capture(tab, `${name}-copy-failed`);
          await open('sheet', 'qr-failed');
          await tab.locator('[data-public-confirm]').click();
          await tab.getByText('The QR could not be drawn. Copy the link instead.').waitFor();
          await capture(tab, `${name}-qr-failed`);
          for (const state of ['loading', 'unavailable', 'empty', 'follow-failed', 'item-failed', '']) {
            await open('guest', state);
            if (state === 'loading') await tab.getByText('Reading public registry…').waitFor();
            else if (state === 'unavailable') await tab.locator('[data-public-again]').waitFor();
            else await tab.locator('[data-public-store]').waitFor();
            if (state === 'follow-failed') {
              await tab.locator('[data-public-follow]').click();
              await tab.getByRole('alert').waitFor();
            }
            if (state === 'item-failed') {
              await tab.locator('[data-public-item]').click();
              await tab.getByRole('alert').waitFor();
            }
            await capture(tab, `${name}-guest-${state || 'ready'}`);
          }
          await tab.locator('[data-public-follow]').click();
          await tab.getByRole('button', { name: 'Following', exact: true }).waitFor();
          await capture(tab, `${name}-guest-followed`);
          const subscriptions = await tab.evaluate(
            async database =>
              await new Promise<unknown[]>((resolve, reject) => {
                const request = indexedDB.open(database, 1);
                request.onsuccess = () => {
                  const database = request.result;
                  const read = database.transaction('subscriptions').objectStore('subscriptions').getAll();
                  read.onsuccess = () => {
                    resolve(read.result);
                    database.close();
                  };
                  read.onerror = () => reject(read.error);
                };
              }),
            databaseName('registry'),
          );
          expect(subscriptions).toHaveLength(1);
          expect(Object.keys(subscriptions[0] as object).sort()).toEqual([
            'daemonId',
            'daemonUrl',
            'followedAt',
            'kind',
            'ownLabel',
            'registryId',
          ]);
          await tab.locator('[data-public-item]').click();
          await tab.locator('[data-registry-sheet="shared-item"]').waitFor();
          await capture(tab, `${name}-item-review`);
          await open('subscriptions');
          await tab.locator('[data-public-store]').waitFor();
          await capture(tab, `${name}-subscriptions`);
          await open('subscriptions', 'forget-failed');
          await tab.getByRole('button', { name: 'Stop following', exact: true }).click();
          await tab.getByRole('alert').waitFor();
          await capture(tab, `${name}-forget-failed`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 120_000);
});
