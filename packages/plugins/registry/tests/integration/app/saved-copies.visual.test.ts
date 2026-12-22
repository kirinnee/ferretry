/** One private scene server, real IndexedDB, signed offline install hand-off, and phone/laptop light/dark captures. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { databaseName } from '@ferretry/app';
import { RegistryInstallPreviewRequestSchema, registryItemReview } from '../../../contract/wire/index.ts';
import {
  verifyRegistryItem,
  verifySignedRegistryManifest,
} from '../../../daemon/lib/relay-wire/registry-wire/registry-signature.ts';
import { signRegistryManifest } from '../../support/registry-crypto.ts';
import { crypto, newIdentity, skillItem, mcpItem, signedFile } from '../../unit/app/support/registry-files.ts';
import { installPreview } from '../../unit/app/support/registry-views.ts';

/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four (width x scheme). */
const CELLS = cells([390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode }))));

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let directory = '';
let verifiedPreviews = 0;
const shots = process.env.FY_RG8_SHOTS_DIR ?? '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'registry-saved-copies-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/saved-copies-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, rc] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (rc !== 0) throw new Error(`saved-copy scene did not build: ${err}`);
  const assets = JSON.parse(out.trim().split('\n').at(-1) ?? '{}') as { css: string; js: string };
  const css = await readFile(assets.css, 'utf8');
  const js = await readFile(assets.js, 'utf8');
  const identity = await newIdentity();
  const file = await signedFile(identity, [skillItem(identity.daemonId), mcpItem(identity.daemonId)]);
  const newer = await signRegistryManifest(crypto, identity, { ...file.signedManifest.manifest, revision: 2 });
  if (!newer.ok) throw new Error('could not sign the test list');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/seed') return Response.json({ file, newer: newer.value });
      if (path === '/preview') {
        const body = RegistryInstallPreviewRequestSchema.parse(await request.json());
        const manifest = await verifySignedRegistryManifest(crypto, body.signedManifest);
        if (!manifest.ok) return new Response('signature refused', { status: 400 });
        const checked = await verifyRegistryItem(crypto, manifest.value, body.item);
        if (!checked.ok) return new Response('digest refused', { status: 400 });
        verifiedPreviews += 1;
        return Response.json(
          installPreview({
            target: body.target,
            publisher: { daemonId: manifest.value.publisher, name: manifest.value.publisherName, firstSeen: true },
            provenance: {
              source: 'registry' as const,
              publisher: manifest.value.publisher,
              publisherName: manifest.value.publisherName,
              registryId: manifest.value.registryId,
              registryName: manifest.value.name,
              itemId: checked.value.itemId,
              kind: checked.value.kind,
              name: checked.value.name,
              version: checked.value.version,
              digest: checked.value.digest,
            },
            review: registryItemReview(body.item),
            secrets: [],
            destination: 'project app',
          }),
        );
      }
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

describe('signed saved registry copies in a browser', () => {
  for (const surface of ['subscriptions', 'skills'])
    for (const { width, mode } of CELLS) {
      it(`${surface}: ${width}px ${mode}, offline and still verifiable by the installing machine`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          timezoneId: 'America/Los_Angeles',
          locale: 'en-US',
          colorScheme: mode,
          reducedMotion: 'reduce',
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${server?.url.origin}/?surface=${surface}&mode=${mode}`);
          await tab.waitForSelector('[data-saved-copy]');
          expect(await tab.locator('[data-saved-copy-status]').textContent()).toContain(
            'kirin-box last answered 3 hours ago',
          );
          if (surface === 'subscriptions') {
            expect(await tab.locator('[data-saved-copy-details] time').count()).toBe(2);
            expect(await tab.getByText('Needs kirin-box', { exact: true }).count()).toBe(1);
          } else {
            expect(await tab.locator('[data-add-skills-updated]').textContent()).toBe('Saved copies');
            expect(await tab.locator('[data-saved-copy-details]').count()).toBe(0);
            expect(await tab.locator('[data-saved-copy-remove]').count()).toBe(0);
          }
          if (shots !== '')
            await tab.screenshot({
              path: join(shots, `saved-copies-${surface}-${width}-${mode}.png`),
              fullPage: true,
            });
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          // Reload into the same browser database without fetching anything from the publisher.
          await tab.goto(`${server?.url.origin}/?surface=${surface}&mode=${mode}&warm=0`);
          await tab.waitForSelector('[data-saved-copy]');
          await tab
            .locator(surface === 'subscriptions' ? '[data-shared-item-install]' : '[data-add-skills-install]')
            .first()
            .click();
          await tab.locator('[data-shared-install-button]').click();
          const scope = tab.locator('[data-registry-scope] [role="combobox"]');
          await scope.waitFor();
          if ((await scope.textContent())?.includes('Choose')) {
            await scope.click();
            await tab.getByRole('option', { name: 'A project', exact: true }).click();
          }
          // The scene provides one project and a Claude runtime; the regular install-from-file picker does the rest.
          const selects = tab.locator('[data-registry-project] [role="combobox"]');
          if ((await selects.count()) > 0) {
            await selects.click();
            await tab.getByRole('option').filter({ hasText: 'app' }).first().click();
          }
          const harness = tab.locator('[data-registry-harness] [role="combobox"]');
          if ((await harness.count()) > 0 && (await harness.textContent())?.includes('Choose')) {
            await harness.click();
            await tab.getByRole('option').filter({ hasText: 'Claude' }).click();
          }
          const preview = tab.locator('[data-registry-preview]');
          await preview.waitFor();
          const before = verifiedPreviews;
          await preview.click();
          await tab.waitForSelector('[data-registry-confirm]');
          expect(verifiedPreviews).toBe(before + 1);
        } finally {
          await context.close();
        }
      }, 60_000);
    }

  it('two tabs keep the newer signed watermark, and verified refusal removes the saved bodies', async () => {
    const context = await browser.newContext();
    try {
      const first = await context.newPage();
      await first.goto(server?.url.origin ?? '');
      await first.waitForSelector('[data-saved-copy]');
      const orphan = async (name: string, write: boolean): Promise<number> =>
        await first.evaluate(
          async ({ name, write }) => {
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
              const request = indexedDB.open(name);
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              const tx = db.transaction('bodies', write ? 'readwrite' : 'readonly');
              const bodies = tx.objectStore('bodies');
              if (write) bodies.put({ partial: true }, 'orphan');
              const count = bodies.count('orphan');
              await new Promise<void>((resolve, reject) => {
                tx.oncomplete = () => resolve();
                tx.onabort = () => reject(tx.error);
              });
              return count.result;
            } finally {
              db.close();
            }
          },
          { name, write },
        );
      expect(await orphan(databaseName('registry-copies'), true)).toBe(1);
      await first.evaluate('window.__savedCopies.list()');
      expect(await orphan(databaseName('registry-copies'), false)).toBe(0);
      const second = await context.newPage();
      await second.goto(`${server?.url.origin}/?warm=0`);
      await second.waitForSelector('[data-saved-copy]');
      expect(await first.evaluate('window.__savedCopies.save(2).then(r => r.kind)')).toBe('saved');
      expect(await second.evaluate('window.__savedCopies.save(1).then(r => r.kind)')).toBe('older');
      expect(await second.evaluate('window.__savedCopies.list().then(r => r.value[0].signed.manifest.revision)')).toBe(
        2,
      );
      await first.evaluate('window.__savedCopies.revoke()');
      expect(await second.evaluate('window.__savedCopies.list().then(r => r.value.length)')).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);
});
