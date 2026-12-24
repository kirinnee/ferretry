/** THROWAWAY: pictures of the plugin switch from a paired phone (real signed app, real daemon, a virtual passkey). */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { startWorld } from './bad-network/world.ts';
setDefaultTimeout(20 * 60_000);
const OUT = process.env.FY_SHOTS ?? '/tmp/shots';
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
test('press, passkey, restart now, held', async () => {
  mkdirSync(OUT, { recursive: true });
  const world = await startWorld({ seed: 7, board: false });
  let shown: () => Promise<void> = async () => undefined;
  try {
    const origin = world.siteOrigin.replace('127.0.0.1', 'localhost');
    process.env.FY_SHOT_ORIGIN = origin;
    const { context, page } = await world.phone();
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    const say = async (tag: string) => console.log(`## ${tag}: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 1500)}`);
    const shot = async (name: string) => {
      await sleep(900);
      await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 78 });
      console.log(`shot ${name}`);
    };
    page.on('console', m => { console.log(`console: ${m.text().slice(0, 300)}`); });
    page.on('pageerror', e => console.log(`pageerror ${e.message.slice(0, 300)}`));
    page.on('framenavigated', f => console.log(`navigated ${new URL(f.url()).pathname}`));
    shown = async () => { console.log(`ALL ROUTES ${world.routeEntries().slice(-25).map(e => `${e.route}=${String(e.status)}`).join(', ')}`); await say('AT THE END'); await shot('failed'); };
    const target = await world.pairTarget();
    await page.goto(`${origin}/pair`);
    await page.evaluate(f => { window.location.hash = f; }, target.fragment);
    const connect = page.getByRole('button', { name: 'Connect' });
    for (let i = 0; i < 6; i += 1) {
      await connect.waitFor({ timeout: 20_000 });
      console.log(`connect ${i}: ${await connect.count()} buttons, enabled ${await connect.first().isEnabled()}`);
      await connect.first().click();
      for (const ms of [200, 1000, 3000]) { await sleep(ms); console.log(`  then ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 240)}`); }
      if ((await connect.count()) === 0) break;
    }
    const routes = (tag: string) => console.log(`ROUTES ${tag}: ${world.routeEntries().filter(e => /passkey|unlock|step|switch|confirm/.test(e.route)).map(e => `${e.route}=${String(e.status)}`).join(', ')}`);
    await sleep(3000);
    routes('after pairing');
    await say(`after Connect at ${new URL(page.url()).pathname}`);
    const offered = page.locator('[data-first-passkey-add]');
    if (await offered.count()) await offered.click();
    else {
      await page.goto(`${origin}/d/${encodeURIComponent(world.daemonId)}/settings/access/security`);
      const add = page.getByRole('button', { name: 'Add a passkey' }).last();
      await add.waitFor({ timeout: 30_000 }).catch(() => undefined);
      await say('security page'); routes('security page');
      await add.click({ timeout: 5000 });
    }
    await sleep(4000);
    await say('passkey added'); routes('passkey added');
    const file = `${world.daemon.home}/config/plugins.yaml`;
    const inFile = () => { try { return readFileSync(file, 'utf8'); } catch { return '(no file)'; } };
    const open = async () => {
      await page.goto(`${origin}/d/${encodeURIComponent(world.daemonId)}/settings/kernel/plugins`);
      await page.locator('[data-plugin="board"] [role=switch]').first().waitFor({ timeout: 60_000 });
      await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 2500 }).catch(() => undefined);
    };
    const board = () => page.locator('[data-plugin="board"] [role=switch]');
    const dialog = page.locator('[data-step-up-dialog]');
    const banner = page.locator('[data-plugins-banner="restart"]');
    const held = page.locator('[data-plugins-held]');
    await page.emulateMedia({ colorScheme: 'light' });
    await open();
    await say('opened');
    const top = async (what: typeof banner) => { await what.scrollIntoViewIfNeeded(); };
    // Not given: nothing changed.
    await board().click();
    await dialog.waitFor({ timeout: 20_000 });
    await dialog.getByRole('button').last().click();
    await dialog.waitFor({ state: 'detached' });
    await sleep(500);
    await say('passkey not given'); console.log(`FILE ${JSON.stringify(inFile())}`);
    await page.locator('[role=alert]').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot('0-passkey-not-given-light');
    const popup = page.locator('[data-held-change="plugins.yaml"]');
    const closePopup = async () => {
      await popup.waitFor({ timeout: 6000 }).catch(() => undefined);
      if (await popup.count()) { await page.keyboard.press('Escape'); await popup.waitFor({ state: 'detached', timeout: 10_000 }); }
    };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await open();
      await board().scrollIntoViewIfNeeded();
      await shot(`1-before-the-press-${scheme}`);
      await board().click();
      await dialog.waitFor({ timeout: 20_000 });
      await shot(`2-passkey-sheet-${scheme}`);
      await page.locator('[data-step-up-confirm]').click();
      await banner.waitFor({ timeout: 20_000 });
      await dialog.waitFor({ state: 'detached' });
      await top(banner);
      await shot(`3-restart-now-${scheme}`);
      await say(`applied ${scheme}`); console.log(`FILE ${JSON.stringify(inFile())}`);
      expect(await held.count()).toBe(0);
      expect(inFile()).toContain('work: on');
      await open();
      await banner.waitFor({ timeout: 20_000 });
      console.log(`after a reload the restart is offered: ${await banner.innerText()}`);
      // Back to off by an edit at the computer (tighter: in effect at once), then Voice turned back on by hand: that waits.
      writeFileSync(file, 'plugins:\n  voice: off\n');
      await sleep(3000);
      expect(JSON.parse((await world.adminCall('GET', '/v1/config/status')).text).pending).toEqual([]);
      // An edit by hand turns Voice back on: it waits; then the press.
      writeFileSync(file, 'plugins:\n  voice: on\n');
      await held.waitFor({ timeout: 30_000 });
      console.log(`by hand: ${await held.innerText()}`);
      await closePopup();
      await board().click();
      await page.waitForFunction(() => document.querySelector('[data-plugins-held]')?.textContent?.includes('work'), null, { timeout: 20_000 });
      expect(await dialog.count()).toBe(0);
      await sleep(2500);
      console.log(`popup after the press: ${await popup.count()} ${(await popup.count()) ? await popup.innerText() : ''}`);
      if (await popup.count()) { await shot(`4a-held-popup-${scheme}`); await closePopup(); }
      await top(held);
      await shot(`4-held-with-an-earlier-change-${scheme}`);
      console.log(`held: ${await held.innerText()}`);
      const status = JSON.parse((await world.adminCall('GET', '/v1/config/status')).text) as { pending: unknown[] };
      expect(status.pending).toHaveLength(1);
      await held.getByRole('button', { name: 'Confirm' }).click();
      await dialog.waitFor({ timeout: 20_000 });
      await page.locator('[data-step-up-confirm]').click();
      await held.waitFor({ state: 'detached', timeout: 20_000 });
      await page.waitForFunction(() => document.querySelector('[data-plugins-banner="restart"]')?.textContent?.includes('Starts: Board and Agenda'), null, { timeout: 20_000 });
      expect(await held.count()).toBe(0);
      await top(banner);
      await shot(`5-after-confirm-${scheme}`);
      console.log(`after Confirm: ${await banner.innerText()}`);
      writeFileSync(file, 'plugins:\n  voice: off\n');
      await sleep(3000);
    }
  } catch (error) {
    await shown().catch(() => undefined);
    throw error;
  } finally {
    await world.stop();
  }
});
