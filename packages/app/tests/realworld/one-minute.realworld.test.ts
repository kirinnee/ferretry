/**
 * Point 170: one real Chrome page, one real daemon, real WebAuthn verification, seven measured steps.
 * The virtual authenticator supplies only the finger; CDP assertion events and credential counters count its touches.
 * FY_MINUTE_WALK_DIR keeps findings.json and small JPEGs. No product code or passkey guard is replaced.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CDPSession, Page } from 'playwright-core';
import { HOSTED_APP_ORIGIN, TRY_INSTANCE } from '../../../../core/kernel/contract/index.ts';
import { sharedChromium, pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageCallDone, pageCallResult, startPageCall } from './one-minute-browser.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
const output = process.env.FY_MINUTE_WALK_DIR ?? join(tmpdir(), 'minute-walk');
const projectPaths = [1, 2, 3, 4, 5].map(n => `projects/00000000-0000-4000-8000-${String(n).padStart(12, '0')}.yaml`);
interface Finding {
  step: number;
  name: string;
  expected: number;
  before: number;
  after: number;
  delta: number;
  events: number;
  elapsedMs: number;
  verdict: 'PASS' | 'BUG' | 'NOT POSSIBLE';
  detail: string;
}
interface FileView {
  etag: string;
  state: string;
  text: string;
}

test('the walk: one passkey covers the next minute, except acts that always ask', async () => {
  await mkdir(output, { recursive: true });
  const findings: Finding[] = [];
  const pictures: string[] = [];
  let world: World | undefined;
  let page: Page | undefined;
  let cdp: CDPSession | undefined;
  let authenticatorId = '';
  let assertions = 0;
  let started = Date.now();
  let lastPasskeyAt = 0;
  let ready = false;
  let setupFailure = '';
  const count = async (): Promise<number> => {
    if (cdp === undefined) return 0;
    const result = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    return result.credentials.reduce((sum, credential) => sum + credential.signCount, 0);
  };
  const picture = async (name: string): Promise<void> => {
    if (page === undefined) return;
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      const file = `${name}-${width}.jpg`;
      await page.screenshot({ path: join(output, file), type: 'jpeg', quality: 78, scale: 'css' });
      pictures.push(file);
    }
    await page.setViewportSize({ width: 390, height: 1000 });
  };
  const step = async (n: number, name: string, expected: number, action: () => Promise<string>): Promise<void> => {
    const before = await count();
    const eventsBefore = assertions;
    let detail = '';
    let possible = true;
    try {
      detail = await action();
    } catch (reason) {
      possible = false;
      detail = reason instanceof Error ? reason.message : String(reason);
      // Ephemeral paths are omitted from the durable findings.
      detail = detail.replace(/\/(?:home|tmp|nix)\/[^\s)]+/gu, '[temporary path]').slice(0, 220);
    }
    const after = await count();
    const delta = after - before;
    if (delta > 0) lastPasskeyAt = Date.now();
    const verdict = !possible
      ? 'NOT POSSIBLE'
      : delta === expected && assertions - eventsBefore === delta
        ? 'PASS'
        : 'BUG';
    const row: Finding = {
      step: n,
      name,
      expected,
      before,
      after,
      delta,
      events: assertions - eventsBefore,
      elapsedMs: Date.now() - started,
      verdict,
      detail,
    };
    findings.push(row);
    console.log(
      `WALK ${n} ${verdict} assertions=${before}->${after} delta=${delta} events=${row.events} expected=${expected} ${detail}`.slice(
        0,
        360,
      ),
    );
  };
  const requireReady = (): { world: World; page: Page } => {
    if (!ready || world === undefined || page === undefined) throw new Error(`setup unavailable: ${setupFailure}`);
    return { world, page };
  };
  const readConfig = async (path: string): Promise<FileView> => {
    if (world === undefined) throw new Error('daemon unavailable');
    const result = await world.adminCall('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
    if (result.status !== 200) throw new Error(`config read ${path} answered ${result.status}`);
    return JSON.parse(result.text) as FileView;
  };
  const held = async (path: string, text: string) => {
    if (world === undefined) throw new Error('daemon unavailable');
    // A file edit from outside an owner request has no person's standing: the real watcher must hold the loosening.
    await writeFile(join(world.daemon.home, 'config', path), text);
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const view = await readConfig(path);
      if (view.state === 'pending') return { path, etag: view.etag };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`${path} was not held by the real config watcher`);
  };
  const call = async <T>(plugin: string, route: string, body: unknown, shot?: string): Promise<T> => {
    const { world, page } = requireReady();
    await startPageCall(page, world.daemonId, plugin, route, { body, quiet: false });
    const end = Date.now() + 30_000;
    while (!(await pageCallDone(page)) && Date.now() < end) {
      const confirm = page.locator('[data-step-up-confirm]').last();
      if (await confirm.isVisible()) {
        if (shot !== undefined) await picture(shot);
        await confirm.click();
      }
      await page.waitForTimeout(50);
    }
    return await pageCallResult<T>(page);
  };
  try {
    await step(1, 'pair, first passkey, unlock', 1, async () => {
      try {
        if (TRY_INSTANCE) throw new Error('this is a passkey-skipping build');
        world = await startWorld({ seed: 170, board: false });
        const health = JSON.parse((await world.adminCall('GET', '/v1/health')).text) as {
          testInstance?: unknown;
          tryInstance?: unknown;
        };
        if (health.testInstance !== undefined || health.tryInstance !== undefined)
          throw new Error('health classifies this daemon as a passkey-skipping test instance');
        // world.ts explicitly disables the master unlock for ordinary CI. Restore production security BEFORE pairing.
        const security = await world.adminCall('PATCH', '/v1/security', { unlockOnOpen: true, stepUpWindowMinutes: 1 });
        if (security.status !== 200) throw new Error(`restoring required unlock answered ${security.status}`);
        for (const path of projectPaths) {
          const saved = await world.adminCall('PUT', '/v1/config/file', { path, text: 'consent:\n  merge: ask\n' });
          if (saved.status !== 200) throw new Error(`seeding a project file answered ${saved.status}`);
        }
        const context = await (await sharedChromium()).newContext({
          viewport: { width: 390, height: 1000 },
          deviceScaleFactor: 1,
          serviceWorkers: 'block',
        });
        // Serve this rig's signed build under the build's accepted HTTPS origin; every byte comes from loopback.
        await context.route(`${HOSTED_APP_ORIGIN}/**`, async route => {
          const url = new URL(route.request().url());
          const response = await fetch(`${world!.siteOrigin}${url.pathname}${url.search}`, {
            headers: { 'accept-encoding': 'identity' },
          });
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        });
        page = await context.newPage();
        cdp = await context.newCDPSession(page);
        await cdp.send('WebAuthn.enable', { enableUI: true });
        ({ authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        }));
        cdp.on('WebAuthn.credentialAsserted', () => {
          assertions += 1;
        });
        const target = await world.pairTarget();
        await page.goto(`${HOSTED_APP_ORIGIN}/pair`);
        await page.evaluate(fragment => {
          window.location.hash = fragment;
        }, target.fragment);
        await pageSettled(page);
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        await page.locator('[data-first-passkey-add]').first().waitFor({ timeout: 60_000 });
        await picture('first-passkey-offer');
        await page.locator('[data-first-passkey-add]').first().click();
        await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
        await page.waitForFunction(() => document.querySelector('[data-step-up-confirm]') === null, null, {
          timeout: 30_000,
        });
        const total = await count();
        if (total !== 1) throw new Error(`first registration/unlock produced ${total} assertions`);
        ready = true;
        started = Date.now();
        lastPasskeyAt = started;
        return 'required passkeys; registration plus unlock; signed app on accepted origin; service worker blocked for local routing';
      } catch (reason) {
        setupFailure = reason instanceof Error ? reason.message : String(reason);
        throw reason;
      }
    });
    await step(2, 'first held project change inside minute', 0, async () => {
      requireReady();
      const item = await held(projectPaths[0]!, 'consent:\n  merge: always\n');
      const result = await call<{ confirmed: boolean }>(
        'kernel',
        'POST /v1/config/confirm',
        item,
        'first-held-confirm',
      );
      if (!result.confirmed) throw new Error('first project change was not confirmed');
      return `confirmed=true withinMinute=${Date.now() - lastPasskeyAt < 60_000}`;
    });
    await step(3, 'second held project change inside minute', 0, async () => {
      requireReady();
      const item = await held(projectPaths[1]!, 'consent:\n  merge: always\n');
      const result = await call<{ confirmed: boolean }>(
        'kernel',
        'POST /v1/config/confirm',
        item,
        'second-held-confirm',
      );
      if (!result.confirmed) throw new Error('second project change was not confirmed');
      return `confirmed=true withinMinute=${Date.now() - lastPasskeyAt < 60_000}`;
    });
    await step(4, 'mint another device code inside minute', 1, async () => {
      const { page } = requireReady();
      await page.evaluate(path => {
        history.pushState(null, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, `/d/${world!.daemonId}/settings/access/security`);
      await page.locator('[data-security-settings]').waitFor({ timeout: 30_000 });
      await page.locator('[data-security-setting="stepUpWindowMinutes"]').scrollIntoViewIfNeeded();
      await picture('security');
      const result = await call<{ code?: string }>('access', 'POST /v1/pair/code', {}, 'add-device-prompt');
      if (typeof result.code !== 'string') throw new Error('no device code was minted');
      return 'a new pairing code minted (value never recorded)';
    });
    await step(5, 'loosen security inside minute', 1, async () => {
      requireReady();
      // The device may raise unlock validity with its own passkey. Raising stepUpWindowMinutes is host-only (mayWiden=false).
      const result = await call<{ view: { settings: { unlockValidityHours: number } } }>(
        'gate',
        'PATCH /v1/security',
        { unlockValidityHours: 9 },
        'loosen-security-prompt',
      );
      if (result.view.settings.unlockValidityHours !== 9) throw new Error('unlock validity was not raised');
      return 'unlockValidityHours=9; minute stays 1; widening minute itself is host-only';
    });
    await step(6, 'joined two-file confirmation; gate stays alone', 0, async () => {
      requireReady();
      const items = [
        await held(projectPaths[2]!, 'consent:\n  merge: always\n'),
        await held(projectPaths[3]!, 'consent:\n  merge: always\n'),
      ];
      const gate = await readConfig('gate.yaml');
      const gateText = gate.text.replace(/unlockValidityHours: 9/u, 'unlockValidityHours: 10');
      if (gateText === gate.text) throw new Error('gate YAML did not contain the saved validity');
      items.push(await held('gate.yaml', gateText));
      const result = await call<{ count: number; results: { path: string; outcome: string }[] }>(
        'kernel',
        'POST /v1/config/confirm-set',
        { items },
        'joined-confirm-prompt',
      );
      const gateResult = result.results.find(row => row.path === 'gate.yaml')?.outcome;
      const gateState = (await readConfig('gate.yaml')).state;
      if (result.count !== 2 || gateResult !== 'alone' || gateState !== 'pending')
        throw new Error(`joined count=${result.count} gate=${gateResult} state=${gateState}`);
      return `confirmed=${result.count} gate=${gateResult} gateState=${gateState}`;
    });
    await step(7, 'after minute, next held change', 1, async () => {
      const { page } = requireReady();
      await page.waitForTimeout(Math.max(0, lastPasskeyAt + 65_000 - Date.now()));
      const item = await held(projectPaths[4]!, 'consent:\n  merge: always\n');
      const result = await call<{ confirmed: boolean }>(
        'kernel',
        'POST /v1/config/confirm',
        item,
        'after-minute-prompt',
      );
      if (!result.confirmed) throw new Error('change after the minute was not confirmed');
      return 'confirmed=true after at least 65 seconds from the last real passkey';
    });
  } finally {
    console.log('WALK VERDICT SHEET');
    for (const row of findings)
      console.log(
        `WALK VERDICT ${row.step} ${row.verdict} counter=${row.before}->${row.after} delta=${row.delta} events=${row.events} expected=${row.expected}`,
      );
    await writeFile(
      join(output, 'findings.json'),
      JSON.stringify(
        {
          findings,
          pictures,
          assertions,
          scope:
            'Real Chrome, real source daemon and signed app; virtual authenticator; accepted HTTPS origin routed to loopback; service worker blocked; no product guards replaced.',
        },
        null,
        2,
      ),
    );
    await page
      ?.context()
      .close()
      .catch(() => undefined);
    await world?.stop().catch(() => undefined);
  }
  expect(findings).toHaveLength(7);
  expect(findings.filter(row => row.verdict !== 'PASS')).toEqual([]);
});
