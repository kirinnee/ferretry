/**
 * THE DEAD-COMPUTER WALK (card F14225). The real signed app, one or two real sandbox daemons, each behind its own
 * loopback port, and a real Chromium at 390 and 1280. A paired computer is made dead in each of the ways a computer dies,
 * and the app is opened fresh and, separately, was already open; every second of the first twenty is read off the page
 * (what stands on it, what a person can press), then the way out is tried (the bare `/settings`, the other computer).
 *
 * It MEASURES; it asserts nothing about the outcome, so it is the same file before and after the fix and its numbers are
 * the before/after of the pull request. Off unless `FY_DEAD_WALK=1`.
 *
 *   FY_DEAD_WALK=1 FY_DEAD_OUT=<folder> [FY_DEAD_ONLY=a,d] [FY_DEAD_VPS=390,1280] \
 *     bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/dead-computer/walk.realworld.test.ts
 *
 * Case keys: `a` daemon stopped, `b` link blacked out, `c1` this device removed there, `c2` a different daemon at the old
 * address, `d` answers nothing, `e1` machine older than the app, `e2` machine newer. A `two-` prefix keeps a second living
 * computer ("Birch") beside the dead one ("Maple"). Names are invented. Loopback only.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { sharedChromium } from '../../support/browser/index.ts';
import {
  type Computer,
  SAMPLES,
  SHOT_AT,
  VIEWPORTS,
  type Vp,
  type Mode,
  type Probe,
  boot,
  breakIt,
  pair,
  probe,
  sleep,
} from './rig.ts';
import { buildSite, serveSite } from '../bad-network/site.ts';

setDefaultTimeout(50 * 60_000);

const on = process.env.FY_DEAD_WALK === '1';

describe.skipIf(!on)('the dead-computer walk', () => {
  const out = process.env.FY_DEAD_OUT ?? join(tmpdir(), `dead-walk-${process.pid}`);
  const only = (process.env.FY_DEAD_ONLY ?? '').split(',').filter(key => key !== '');
  const vps = (process.env.FY_DEAD_VPS ?? '390,1280').split(',') as Vp[];
  mkdirSync(out, { recursive: true });
  const log = (record: unknown): void => {
    const line = JSON.stringify(record);
    appendFileSync(join(out, 'walk.jsonl'), `${line}\n`);
    console.log(`WALK ${line}`);
  };

  const cases: readonly { readonly key: string; readonly version?: (app: string) => string; readonly fresh?: true }[] =
    [
      { key: 'a' },
      { key: 'b' },
      { key: 'c1' },
      { key: 'c2' },
      { key: 'd' },
      { key: 'e1', version: () => '4.0.0', fresh: true },
      { key: 'e2', version: () => '99.0.0', fresh: true },
      { key: 'two-a' },
      { key: 'two-c1' },
      { key: 'two-d' },
    ];

  test('walk', async () => {
    const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as {
      generated: { appVersion: string };
    };
    const app = generated.generated.appVersion;
    const registry = await realDaemonRegistry();
    const built = await buildSite('off');
    const site = serveSite(built.files);
    const siteOrigin = `http://127.0.0.1:${site.port}`;
    const browser = await sharedChromium();
    log({ at: 'start', app, vps });
    try {
      for (const entry of cases) {
        if (only.length > 0 && !only.includes(entry.key)) continue;
        const two = entry.key.startsWith('two-');
        const key = entry.key.replace(/^two-/u, '');
        for (const vp of vps) {
          for (const mode of (entry.fresh === true ? ['fresh'] : ['fresh', 'open']) as Mode[]) {
            const label = `${entry.key}-${mode}-${vp}`;
            let dead: Computer | undefined;
            let living: Computer | undefined;
            let context: BrowserContext | undefined;
            try {
              const version = entry.version?.(app) ?? app;
              // The living one is paired FIRST so the dead one is the one the app opens on (the newest pairing).
              if (two) living = await boot({ name: 'Birch', version: app, registry });
              dead = await boot({ name: 'Maple', version, registry });
              context = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'allow' });
              const setup = await context.newPage();
              if (living !== undefined) await pair(siteOrigin, setup, living, out);
              await pair(siteOrigin, setup, dead, out);
              // The worker installs the whole release before it takes over: the app then opens from this device whatever the machine does.
              await setup
                .waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
                  timeout: 180_000,
                  polling: 500,
                })
                .catch(() => undefined);
              await setup.close();
              const page = await context.newPage();
              const start = performance.now();
              let t0 = start;
              if (mode === 'open') {
                await page.goto(`${siteOrigin}/app/`);
                await page.waitForURL(/\/d\//u, { timeout: 30_000 }).catch(() => undefined);
                // The first visit offers the setup rail: a person taps Skip for now once, and the machine's own page stands.
                await page
                  .getByRole('button', { name: 'Skip for now' })
                  .click({ timeout: 5000 })
                  .catch(() => undefined);
                await sleep(3000);
                dead = await breakIt(key, dead, registry);
                t0 = performance.now();
              } else {
                dead = await breakIt(key, dead, registry);
                t0 = performance.now();
                await page.goto(`${siteOrigin}/app/`, { waitUntil: 'commit' }).catch(() => undefined);
              }
              const timeline: { atMs: number; probe: Probe }[] = [];
              for (const at of SAMPLES) {
                const wait = at - (performance.now() - t0);
                if (wait > 0) await sleep(wait);
                timeline.push({ atMs: Math.round(performance.now() - t0), probe: await probe(page) });
                if (SHOT_AT.has(at)) await page.screenshot({ path: join(out, `${label}-t${at / 1000}.png`) });
              }
              // The way out: the bare Settings page (a reload of it, as a bookmark would), then the other computer.
              await page.goto(`${siteOrigin}/settings`).catch(() => undefined);
              await sleep(3000);
              const settings = await probe(page);
              await page.screenshot({ path: join(out, `${label}-settings.png`) });
              let other: Probe | undefined;
              if (living !== undefined) {
                await page.goto(`${siteOrigin}/d/${encodeURIComponent(living.id)}`).catch(() => undefined);
                await sleep(4000);
                other = await probe(page);
                await page.screenshot({ path: join(out, `${label}-other.png`) });
              }
              log({ label, case: entry.key, mode, vp, timeline, settings, other });
              await page.close();
            } catch (error) {
              log({
                label,
                case: entry.key,
                mode,
                vp,
                error: String(error instanceof Error ? error.message : error).split('\n')[0],
              });
            } finally {
              await context?.close().catch(() => undefined);
              for (const computer of [dead, living]) {
                if (computer === undefined) continue;
                computer.shaper.stop();
                await computer.daemon.stop().catch(() => undefined);
              }
            }
          }
        }
      }
    } finally {
      await site.stop();
      await rm(built.work, { recursive: true, force: true });
      writeFileSync(join(out, 'done'), 'done\n');
    }
    expect(true).toBe(true);
  });
});
