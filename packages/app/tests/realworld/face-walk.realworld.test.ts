/** THROWAWAY: a real daemon, the stand-in claude, the real signed app in real Chrome. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { type FreshDaemon, startFreshDaemon } from '../../../plugins/runtimes/tests/support/fresh-daemon.ts';
import { buildSite, serveSite } from './bad-network/site.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { buildFaceFrame } from '../../scripts/build-face-shell.ts';

setDefaultTimeout(900_000);
const ROOT = path.resolve(import.meta.dir, '../../../..');
const FY = `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}" "$@"\n`;
const SHOTS = process.env.WALK_SHOTS ?? '/tmp/walk';
const log = (line: string): void => void process.stderr.write(`WALK ${line}\n`);

let daemon: FreshDaemon;
let site: ReturnType<typeof serveSite>;
let daemonId = '';
let chat = '';
const files: Record<string, string> = {};
const seenProblems: string[] = [];

const ok = async (method: string, route: string, body?: unknown) => {
  const answer = await daemon.call(method, route, body);
  if (answer.status >= 300) throw new Error(`${method} ${route} ${answer.status} ${answer.text.slice(0, 500)}\n${daemon.logs().slice(-1500)}`);
  return answer.json;
};
let lastWait = 'start';
const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 90_000): Promise<T> => {
  lastWait = `until: ${what} (limit ${ms / 1000} s)`;
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await Bun.sleep(300);
  }
};
const applied = async (change: unknown) => {
  const staged = await ok('POST', '/v1/runtimes/proposals', { change });
  await ok('POST', `/v1/runtimes/proposals/${staged.id}/apply`, {});
};
const signIn = async (id: string) => {
  const started = await ok('POST', '/v1/logins/sign-in', { loginId: id });
  const flow = `/v1/logins/sign-in/${started.flowId}`;
  await until('sign-in page', async () => (await ok('GET', flow)).state === 'awaiting-code');
  await ok('POST', flow, { code: 'first-code#first-state' });
  await until('sign-in', async () => (await ok('GET', flow)).state === 'complete', 30_000);
};
const credentialFiles = async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob('fy-home/**/.credentials.json').scan({ cwd: daemon.root, dot: true, onlyFiles: true, followSymlinks: false }))
    found.push(path.join(daemon.root, file));
  return found;
};
beforeAll(async () => {
  process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
  await mkdir(SHOTS, { recursive: true });
  const built = await buildSite();
  site = serveSite(built.files);
  daemon = await startFreshDaemon({ signedInToClaude: true, clientBesideDaemon: FY });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await until('the limits are off', async () => {
    const pending = (await ok('GET', '/v1/config/status')).pending ?? [];
    const held = pending.filter((item: any) => item.path.startsWith('limits'));
    for (const item of held) await ok('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    return held.length > 0;
  });
  await ok('PATCH', '/v1/security', { unlockOnOpen: false });
  await applied({ kind: 'setup.import', include: ['claude-code'] });
  for (const id of ['claude-work']) {
    const before = await credentialFiles();
    const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id, harness: 'claude-code' });
    await ok('POST', `/v1/logins/changes/${added.id}/apply`, {});
    await signIn(id);
    const fresh = (await credentialFiles()).filter(file => !before.includes(file));
    log(`${id}: ${fresh.length} new credential file(s)`);
    files[id] = fresh[0] as string;
  }
  await applied({ kind: 'runtime.put', name: 'work', credential: 'claude-work', profile: 'claude-starter', create: true, addAnother: true });
  const made = await ok('POST', '/v1/ferrets', { folder: daemon.project, harness: 'claude-code', mode: 'interactive', runtime: 'work' });
  chat = made.id;
  await until('the ferret is ready', async () => (await ok('GET', `/v1/ferrets/${chat}`)).state === 'idle');
  await writeFile(path.join(daemon.root, 'url.txt'), daemon.url);
  daemonId = (await ok('GET', '/v1/pair/identity')).daemonId;
}, 900_000);

afterAll(async () => {
  await site?.stop();
  await daemon?.stop();
});

const pair = async (context: BrowserContext): Promise<Page> => {
  const minted = await ok('POST', '/v1/pair/code', {});
  const fields = new Map<string, string>(new URL(minted.pairUrl).hash.slice(1).split(';').slice(1).map((part: string) => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]));
  const page = await context.newPage();
  page.on('pageerror', error => seenProblems.push(`pageerror ${String(error).slice(0, 200)}`));
  await page.goto(`http://127.0.0.1:${site.port}/pair`);
  await page.evaluate(fragment => { window.location.hash = fragment; }, `v1;url=${encodeURIComponent(daemon.url)};code=${minted.code};fp=${fields.get('fp') ?? ''}`);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 30_000 }).catch(async () => {
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click();
    await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  });
  return page;
};
const clearAsk = async (page: Page, base: string): Promise<void> => {
  await page.goto(`${base}/d/${encodeURIComponent(daemonId)}/ferrets/${chat}/chat`);
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(3_000);
  const allow = page.locator('[data-permission-option="1"]');
  if ((await allow.count()) > 0) {
    await allow.first().click({ timeout: 10_000 }).catch(() => undefined);
    await until('the left-over card is gone', async () => ((await page.locator('[data-permission-request]').count()) === 0 ? true : undefined), 90_000).catch(() => undefined);
  }
};
const STARTER = await readFile(path.join(ROOT, 'packages/app/tests/integration/face-starters/single.html'), 'utf8');
const sizes = [
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  { name: '1280', options: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
] as const;

describe('a face is on and a real permission request arrives', () => {
  for (const size of sizes)
    test(`at ${size.name}`, async () => {
      const browser = await sharedChromium();
      const shell = await buildFaceFrame();
      const context = await browser.newContext({ ...size.options, serviceWorkers: 'allow' });
      await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
      const page = await pair(context);
      let n = 0;
      const shot = async (name: string) => {
        n += 1;
        await Bun.sleep(300);
        await page.screenshot({ path: `${SHOTS}/face-${size.name}-${String(n).padStart(2, '0')}-${name}.jpg`, type: 'jpeg', quality: 78 });
      };
      const base = `http://127.0.0.1:${site.port}`;
      const home = `${base}/d/${encodeURIComponent(daemonId)}`;
      await page.goto(home);
      await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
      await clearAsk(page, base);
      await page.goto(home);
      await Bun.sleep(5_000);
      const homeFirst = await page.evaluate(() => (document.body.innerText ?? '').split('\n').filter(line => line.trim() !== '').slice(0, 40));
      log(`${size.name} NEEDS the NORMAL home before the look goes on says: ${JSON.stringify(homeFirst)}`);
      // The look goes on (a press of the app's own does this; the walk writes the same record), and the HOME page opens again.
      await page.evaluate(value => window.localStorage.setItem('fy.face.look.v1', value), JSON.stringify({ file: STARTER, off: false }));
      await page.reload();
      await page.waitForSelector('.fy-face', { timeout: 60_000 });
      await page.locator('.fy-face__chat[data-place="hole"]').waitFor({ timeout: 90_000 });
      await page.waitForTimeout(3_000);
      await shot('face-on-chat-in-hole');
      log(`${size.name} corner: ${await page.locator('.fy-face__corner').innerText()}`);
      const state = () =>
        page.evaluate(() => ({
          stage: document.querySelector('.fy-face__stage') !== null,
          held: document.querySelector('.fy-face__stage[data-chat-held]') !== null,
          shown: document.querySelector('.fy-face__stage[data-shown]') !== null,
          place: document.querySelector('.fy-face__chat')?.getAttribute('data-place') ?? 'none',
          line: document.querySelector('.fy-face__name')?.textContent ?? '',
          cover: document.querySelector('[data-fy-face-cover]') !== null,
          text: (document.querySelector('.fy-face__chat')?.textContent ?? '').length,
          inputBottom: (() => {
            const box = document.querySelector('.fy-face__chat [data-live-editor]')?.getBoundingClientRect();
            return box === undefined ? -1 : Math.round(window.innerHeight - box.bottom);
          })(),
        }));
      // WHAT IS THE ONE? The corner's number, what the daemon lists as open asks, and what the normal home says at the same moment.
      const corner = await page.locator('.fy-face__corner').innerText();
      for (const route of ['/v1/agenda/open', '/v1/agenda?waiting=owner', '/v1/requests', '/v1/agenda']) {
        const answer = await daemon.call('GET', route).catch((error: unknown) => ({ status: -1, text: String(error), json: undefined }));
        log(`${size.name} NEEDS ${route}: ${answer.status} ${String(answer.text).slice(0, 700)}`);
      }
      await page.locator('.fy-face__corner-button').click();
      const menuText = await page.locator('.fy-face__menu').innerText().catch(() => 'no menu');
      log(`${size.name} NEEDS corner "${corner}"; menu: ${menuText.replace(/\n/g, ' | ')}`);
      await page.keyboard.press('Escape');
      const before = await state();
      log(`${size.name} before: ${JSON.stringify(before)}`);
      expect(before.place).toBe('hole');
      expect(before.shown).toBe(true);
      expect(before.inputBottom).toBeLessThan(260);

      const keyFile = path.join(daemon.root, 'permission-key.txt');
      const pressed = () => readFile(keyFile, 'utf8').then(() => true, () => false);
      const cardGone = () => until('the card of the last answer is gone', async () => ((await page.locator('[data-permission-request]').count()) === 0 ? true : undefined), 90_000);
      const ask = async () => {
        await cardGone().catch(() => undefined);
        await rm(keyFile, { force: true });
        await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
      };
      const spotOf = async () => {
        const box = await page.locator('[data-permission-option="1"]').boundingBox();
        if (box === null) throw new Error('Allow has no box');
        return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      };
      const tapAt = (spot: { x: number; y: number }) => page.mouse.click(spot.x, spot.y).catch(() => undefined);
      const fingerOn = (spot: () => { x: number; y: number }) => {
        const handle = { on: true, taps: 0 };
        const run = (async () => {
          while (handle.on) {
            handle.taps += 1;
            await tapAt(spot());
            await Bun.sleep(150);
          }
        })();
        return { stop: async () => { handle.on = false; await run; return handle.taps; } };
      };

      // ROUND A: a finger taps ONE fixed spot five times a second while the real request arrives. No key may reach the stand-in.
      const fixed = size.name === '390' ? { x: 195, y: 700 } : { x: 640, y: 600 };
      const fingerA = fingerOn(() => fixed);
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      await Bun.sleep(600);
      const during = await state();
      const keyDuringA = await pressed();
      const tapsA = await fingerA.stop();
      const cornerNow = await page.evaluate(() => {
        const box = document.querySelector('.fy-face__corner')?.getBoundingClientRect();
        return { text: document.querySelector('.fy-face__corner')?.textContent ?? '', height: box === undefined ? -1 : Math.round(box.height), width: box === undefined ? -1 : Math.round(box.width) };
      });
      log(`${size.name} A corner while the card stands: ${JSON.stringify(cornerNow)}`);
      expect(cornerNow.height).toBeLessThanOrEqual(60);
      log(`${size.name} A: taps ${tapsA}; state ${JSON.stringify(during)}; key while tapping ${keyDuringA}`);
      await shot('A-card-while-tapping');
      expect(keyDuringA).toBe(false);
      expect(during.shown).toBe(false);
      expect(during.held).toBe(true);
      expect(during.place).toBe('whole');
      expect(during.line).toContain('asks you something');
      // Where Allow really stands after the wait, and what lies under that spot: it is Allow, once the cover is gone.
      await Bun.sleep(1_200);
      const spot = await spotOf();
      const under = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return el?.closest('[data-permission-option]')?.getAttribute('data-permission-option') ?? el?.tagName ?? 'none'; }, spot);
      log(`${size.name} A: Allow stands at ${JSON.stringify(spot)}; under that spot after the wait: option ${under}`);
      expect(under).toBe('1');
      await shot('A-card-armed');
      await tapAt(spot);
      await until('A: the stand-in got the key', pressed, 60_000);
      await Bun.sleep(2_500);
      const answered = await state();
      log(`${size.name} A answered: ${JSON.stringify(answered)}`);
      await shot('A-after-allow');

      // ROUND B: the finger taps ON Allow's own spot (found in round A) from before the card exists. During the wait no key; the SAME taps after it press (the control).
      const fingerB = fingerOn(() => spot);
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      await Bun.sleep(1_500);
      const keyDuringB = await pressed();
      const tapsB = await fingerB.stop();
      log(`${size.name} B: ${tapsB} taps on Allow's own spot, key during them: ${keyDuringB} (a steady finger renews the wait by design)`);
      expect(keyDuringB).toBe(false);
      await Bun.sleep(1_200);
      await tapAt(spot);
      await until('B (control): ONE tap on that spot after the wait presses Allow', pressed, 60_000);
      log(`${size.name} B control: one tap after the wait pressed it`);
      await Bun.sleep(2_500);

      // ROUND C: a window of the app opens and closes over the asking chat; a tap 100 ms later presses nothing.
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      await Bun.sleep(1_500);
      await page.evaluate(() => {
        const sheet = document.createElement('div');
        sheet.id = 'walk-window';
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.style.cssText = 'position:fixed;inset:20% 10%;background:#fff;z-index:99999';
        document.body.appendChild(sheet);
      });
      await Bun.sleep(700);
      const withWindow = await state();
      log(`${size.name} C: with a window of the app open: ${JSON.stringify(withWindow)}`);
      await shot('C-window-open');
      await page.evaluate(() => document.getElementById('walk-window')?.remove());
      await Bun.sleep(100);
      await tapAt(spot);
      await Bun.sleep(300);
      const keyAfterWindow = await pressed();
      log(`${size.name} C: key after a tap 100 ms after the window closed: ${keyAfterWindow}`);
      expect(keyAfterWindow).toBe(false);
      await Bun.sleep(1_200);
      await tapAt(spot);
      await until('C: Allow works after the wait', pressed, 60_000);
      await Bun.sleep(2_500);

      // ROUND D: Back from the asking chat brings the look.
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      await Bun.sleep(1_500);
      await shot('D-card-whole');
      if (size.name === '390') {
        // A short window, as with the keyboard up.
        await page.setViewportSize({ width: 390, height: 430 });
        await Bun.sleep(1_000);
        await shot('D-card-short-window');
        log(`390 D short window: ${JSON.stringify(await state())}`);
        await page.setViewportSize({ width: 390, height: 844 });
        await Bun.sleep(1_000);
      }
      await page.locator('.fy-face__back').click({ timeout: 10_000 });
      await Bun.sleep(1_500);
      const afterBack = await state();
      log(`${size.name} D: after Back: ${JSON.stringify(afterBack)}`);
      await shot('D-after-back');
      expect(afterBack.shown).toBe(true);

      // ROUND E: the count of the others is a button; it must lead to the list of what waits, with the look still on (Back to brings it back).
      const needsButton = page.locator('.fy-face__needs');
      if ((await needsButton.count()) > 0) {
        const label = await needsButton.innerText();
        await needsButton.click();
        await Bun.sleep(2_500);
        const away = await state();
        const lines = await page.evaluate(() => (document.body.innerText ?? '').split('\n').filter(line => line.trim() !== '').slice(0, 30));
        log(`${size.name} E: pressed "${label}": state ${JSON.stringify(away)}; the page then says: ${JSON.stringify(lines)}; URL ${page.url()}`);
        await shot('E-after-needs-press');
        expect(away.shown).toBe(false);
        await page.locator('.fy-face__corner-button').click();
        await page.getByRole('menuitem', { name: /^Back to/ }).click();
        await Bun.sleep(1_500);
        log(`${size.name} E: after Back to: ${JSON.stringify(await state())}`);
      } else log(`${size.name} E: no count button (nothing waits)`);

      // The way back by the address: the page is LOADED at /look and the Normal look stays.
      await page.goto(`${base}/look`);
      await Bun.sleep(4_000);
      const faces = await page.locator('.fy-face').count();
      const kept = await page.evaluate(() => window.localStorage.getItem('fy.face.look.v1') !== null);
      log(`${size.name} /look: faces on page ${faces}; the look is kept: ${kept}`);
      await shot('look-address');
      await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
      await Bun.sleep(4_000);
      const homeLines = await page.evaluate(() => (document.body.innerText ?? '').split('\n').filter(line => /need|waiting|ask|agenda|open/i.test(line)).slice(0, 12));
      log(`${size.name} NEEDS the normal home says: ${JSON.stringify(homeLines)}`);
      await shot('normal-home');
      expect(faces).toBe(0);
      expect(kept).toBe(true);
      await context.close();
    });
});

// CONTROL: the same early taps on Allow's own spot, with the wait taken out by a throwaway line (the pics branch patches face-layer.tsx:
// no dead cover, always armed). They MUST press the key, else the early taps of the real rounds prove nothing.
describe('control: the wait taken out', () => {
  for (const size of sizes)
    test(`at ${size.name}`, async () => {
      const browser = await sharedChromium();
      const shell = await buildFaceFrame();
      const context = await browser.newContext({ ...size.options, serviceWorkers: 'allow' });
      await context.addInitScript(() => { (window as unknown as { __fyNoWait: boolean }).__fyNoWait = true; });
      await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
      const page = await pair(context);
      const base = `http://127.0.0.1:${site.port}`;
      await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
      await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
      await clearAsk(page, base);
      await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
      await page.evaluate(value => window.localStorage.setItem('fy.face.look.v1', value), JSON.stringify({ file: STARTER, off: false }));
      await page.reload();
      await page.locator('.fy-face__chat[data-place="hole"]').waitFor({ timeout: 90_000 });
      await page.waitForTimeout(3_000);
      const keyFile = path.join(daemon.root, 'permission-key.txt');
      const pressed = () => readFile(keyFile, 'utf8').then(() => true, () => false);
      const ask = async () => {
        await rm(keyFile, { force: true });
        await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
      };
      // Warm-up: find where Allow stands, then press it.
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      await Bun.sleep(300);
      const box = await page.locator('[data-permission-option="1"]').boundingBox();
      if (box === null) throw new Error('Allow has no box');
      const spot = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      await page.mouse.click(spot.x, spot.y);
      await until('control warm-up: the first press', pressed, 60_000);
      await until('control: the card of the warm-up is gone', async () => ((await page.locator('[data-permission-request]').count()) === 0 ? true : undefined), 90_000);
      // The control: a finger on that spot from BEFORE the card exists, the wait taken out: the early taps must reach Allow.
      let on = true;
      const finger = (async () => {
        while (on) {
          await page.mouse.click(spot.x, spot.y).catch(() => undefined);
          await Bun.sleep(150);
        }
      })();
      await ask();
      await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
      const early = await until('control: early taps pressed Allow with no wait', pressed, 20_000).then(() => true, () => false);
      on = false;
      await finger;
      log(`${size.name} CONTROL: early taps on Allow's spot, wait taken out, pressed the key: ${early}`);
      expect(early).toBe(true);
      await context.close();
    });
});

// ROUND F: the look ENDS (flood, a throw at its start, Normal look) over the ferret's OWN chat page while a real request stands and a finger
// is on Allow's spot. The wait belongs to the layer: no key for 750 ms after it ends. CONTROL: the same with the wait taken out presses the key.
const PLAIN = await readFile(path.join(ROOT, 'packages/app/tests/integration/face-starters/plain.html'), 'utf8');
const FLOOD = await readFile(path.join(ROOT, 'packages/app/tests/integration/face-starters/flood.html'), 'utf8');
const BOOM = await readFile(path.join(ROOT, 'packages/app/tests/integration/face-starters/boom.html'), 'utf8');

const endRoundInner = async (variant: 'normal' | 'flood' | 'boom', noWait: boolean, size: (typeof sizes)[number]): Promise<void> => {
  const browser = await sharedChromium();
  const shell = await buildFaceFrame();
  const context = await browser.newContext({ ...size.options, serviceWorkers: 'allow' });
  if (noWait) await context.addInitScript(() => { (window as unknown as { __fyNoWait: boolean }).__fyNoWait = true; });
  await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
  const page = await pair(context);
  const base = `http://127.0.0.1:${site.port}`;
  const tag = `${size.name} ${variant}${noWait ? '-control' : ''}`;
  await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
  await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
  await clearAsk(page, base); // ends on the ferret's own chat page
  const keyFile = path.join(daemon.root, 'permission-key.txt');
  const pressed = () => readFile(keyFile, 'utf8').then(() => true, () => false);
  const cardGone = () => until('the card is gone', async () => ((await page.locator('[data-permission-request]').count()) === 0 ? true : undefined), 90_000);
  const ask = async () => {
    await rm(keyFile, { force: true });
    await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
  };
  // Warm-up with no look: where Allow stands on this page, and one real press.
  await ask();
  await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
  await Bun.sleep(400);
  const box = await page.locator('[data-permission-option="1"]').boundingBox();
  if (box === null) throw new Error('Allow has no box');
  const spot = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  await page.mouse.click(spot.x, spot.y);
  await until('warm-up press', pressed, 60_000);
  await cardGone();
  const tap = () => page.mouse.click(spot.x, spot.y).catch(() => undefined);
  const lookOn = async (file: string) => {
    await page.evaluate(value => {
      window.localStorage.setItem('fy.face.look.v1', value);
      window.sessionStorage.setItem('fy.face.shown.v1', '1');
    }, JSON.stringify({ file, off: false }));
    await page.reload(); // a RELOAD of a tab whose look was on shows the look again, over this chat page
  };
  const gone = () => until('the look is gone', async () => ((await page.locator('.fy-face').count()) === 0 ? true : undefined), 60_000);
  const present = () => until('the look is on', async () => ((await page.locator('.fy-face__stage[data-shown]').count()) > 0 ? true : undefined), 60_000);
  let early = false;
  if (variant === 'boom') {
    // The card stands first; then the page is reloaded with a look that throws at its start.
    await ask();
    await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
    await lookOn(BOOM);
    let on = true;
    const finger = (async () => { while (on) { await tap(); await Bun.sleep(60); } })();
    await present().catch(() => undefined);
    await gone().catch(() => undefined);
    await Bun.sleep(500);
    early = await pressed();
    on = false;
    await finger;
  } else {
    await lookOn(variant === 'flood' ? FLOOD : PLAIN);
    await present();
    await Bun.sleep(1_500);
    // The finger is on Allow's spot from BEFORE the card exists, and stays until 500 ms after the look ended.
    let on = true;
    const finger = (async () => { while (on) { await tap(); await Bun.sleep(60); } })();
    await ask();
    lastWait = 'the card to appear (limit 120 s)';
    await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 }).catch(() => undefined);
    if (variant === 'flood') {
      await gone();
    } else {
      await page.locator('.fy-face__normal').click();
    }
    await Bun.sleep(500);
    early = await pressed();
    on = false;
    await finger;
  }
  const cardStill = await page.locator('[data-permission-request]').count();
  log(`F ${tag}: the card still stands after the look ended: ${cardStill > 0}`);
  if (variant !== 'boom') expect(cardStill).toBeGreaterThan(0); // boom: the early tap answers the card, so none stands after; // else the row proves nothing: the look ended before the card
  log(`F ${tag}: early taps after the look ended on Allow's spot pressed the key: ${early}`);
  if (variant === 'boom') {
    // A look that throws at its START ends while the APP is still the screen (the first picture never stood): nothing changed there, so no
    // cover, and an early tap on a real Allow presses it, rightly (adara). The row proves the app stayed whole and pressable, with or without the wait.
    expect(early).toBe(true);
  } else if (!noWait) {
    expect(early).toBe(false);
    await Bun.sleep(1_000);
    const under = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return el?.closest('[data-permission-option]')?.getAttribute('data-permission-option') ?? el?.tagName ?? 'none'; }, spot);
    log(`F ${tag}: after the wait, under Allow's spot stands option ${under}`);
    expect(under).toBe('1');
    await tap();
    const later = await until('one tap after the wait presses Allow', pressed, 20_000).then(() => true, () => false);
    log(`F ${tag}: ONE tap after the wait pressed it: ${later}`);
    expect(later).toBe(true);
  } else {
    expect(early).toBe(true);
  }
  await context.close();
};

// Each row says how long it took and what it was waiting for (a failure names the step); WALK_REVERSE=1 registers the rows in turned order.
const endRound = async (variant: 'normal' | 'flood' | 'boom', noWait: boolean, size: (typeof sizes)[number]): Promise<void> => {
  const started = Date.now();
  const tag = `${size.name} ${variant}${noWait ? '-control' : ''}`;
  lastWait = 'start';
  try {
    await endRoundInner(variant, noWait, size);
    log(`F ${tag}: row took ${Math.round((Date.now() - started) / 1000)} s; last wait: ${lastWait}`);
  } catch (error) {
    log(`F ${tag}: FAILED after ${Math.round((Date.now() - started) / 1000)} s; last wait: ${lastWait}; ${String(error).slice(0, 300)}`);
    throw error;
  }
};
const endRows: readonly (readonly [string, 'normal' | 'flood' | 'boom', boolean])[] = [
  ['Normal look', 'normal', false],
  ['the look floods', 'flood', false],
  ['the look throws at its start', 'boom', false],
  ['control: Normal look, wait taken out', 'normal', true],
  ['control: the look floods, wait taken out', 'flood', true],
  ['control: the look throws at its start, wait taken out', 'boom', true],
];
for (const size of sizes) {
  describe(`the look ends over the ferret own chat page at ${size.name}`, () => {
    for (const [name, variant, noWait] of process.env.WALK_REVERSE === '1' ? [...endRows].reverse() : endRows) {
      test(name, () => endRound(variant, noWait, size), 300_000);
    }
  });
}

// PRECHECK (runs first, alone): with the look OFF the card is asked once and must carry an Allow, else the run ends here and says why.
describe('precheck: the stand-in screen is read whole', () => {
  test('a card asked with no look has an Allow', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ ...sizes[0].options, serviceWorkers: 'allow' });
    const page = await pair(context);
    const base = `http://127.0.0.1:${site.port}`;
    await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
    await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
    await clearAsk(page, base);
    await rm(path.join(daemon.root, 'permission-key.txt'), { force: true });
    await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
    await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
    await Bun.sleep(1_500);
    const allows = await page.locator('[data-permission-option="1"]').count();
    const words = await page.locator('[data-permission-request]').first().innerText();
    log(`PRECHECK: Allow rows ${allows}; the card says: ${JSON.stringify(words.slice(0, 400))}`);
    await page.screenshot({ path: path.join(SHOTS, 'precheck-card.jpg'), type: 'jpeg', quality: 70 }).catch(() => undefined);
    expect(allows).toBeGreaterThan(0);
    await page.locator('[data-permission-option="1"]').first().click();
    await until('the precheck press', () => readFile(path.join(daemon.root, 'permission-key.txt'), 'utf8').then(() => true, () => undefined), 60_000);
    await context.close();
  }, 300_000);
});

// ROUND G: the line of the Normal look stands at the TOP, over a chat page with a standing Allow, and takes REAL taps. A double tap on each of
// its buttons: the second tap lands on a cover of ours, never on the app below. At 390 it does not reach Allow.
describe('the line of the Normal look', () => {
  test('Dismiss, Back to my look and Remove this look take the tap; the second tap of a double tap reaches nothing below', async () => {
    const browser = await sharedChromium();
    const shell = await buildFaceFrame();
    const context = await browser.newContext({ ...sizes[0].options, serviceWorkers: 'allow' });
    await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
    const page = await pair(context);
    const base = `http://127.0.0.1:${site.port}`;
    await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
    await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
    await clearAsk(page, base);
    const keyFile = path.join(daemon.root, 'permission-key.txt');
    await rm(keyFile, { force: true });
    await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
    await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
    const lookOn = async () => {
      await page.evaluate(value => {
        window.localStorage.setItem('fy.face.look.v1', value);
        window.sessionStorage.setItem('fy.face.shown.v1', '1');
      }, JSON.stringify({ file: PLAIN, off: false }));
      await page.reload();
      await page.locator('.fy-face__stage[data-shown]').waitFor({ timeout: 60_000 });
      await page.evaluate(() => {
        const w = window as unknown as { __out: number };
        w.__out = 0;
        document.addEventListener('click', event => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          if (target.closest('.fy-face__notice, [data-fy-face-cover], .fy-face__corner, .fy-face')) return;
          w.__out += 1;
        }, true);
      });
      await Bun.sleep(1_000);
    };
    const out = () => page.evaluate(() => (window as unknown as { __out: number }).__out);
    const center = async (label: string) => {
      const box = await page.locator('.fy-face__notice button', { hasText: new RegExp('^' + label + '$') }).boundingBox();
      if (box === null) throw new Error(label + ' has no box');
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    };
    const lineBoxes = async () => {
      const line = await page.locator('.fy-face__notice').boundingBox();
      const allow = await page.locator('[data-permission-option="1"]').boundingBox();
      return { line, allow };
    };
    const normalLook = async () => {
      await page.locator('.fy-face__normal').click();
      await page.locator('.fy-face__notice').waitFor({ timeout: 10_000 });
    };
    const doubleTap = async (label: string) => {
      const spot = await center(label);
      await page.mouse.click(spot.x, spot.y);
      await Bun.sleep(80);
      await page.mouse.click(spot.x, spot.y);
      await Bun.sleep(200);
    };
    // 1. Dismiss
    await lookOn();
    await normalLook();
    const squeezed = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.fy-face__notice button')].map(button => ({
        word: button.textContent,
        over: button.scrollWidth > button.clientWidth,
        high: Math.round(button.getBoundingClientRect().height),
        lines: Math.round(button.getBoundingClientRect().height / Math.max(1, parseFloat(getComputedStyle(button).lineHeight) || 20)),
      })),
    );
    log(`390 G: the buttons of our line: ${JSON.stringify(squeezed)}`);
    for (const button of squeezed) {
      expect(button.over).toBe(false);
      expect(button.high).toBeGreaterThanOrEqual(44);
    }
    const boxes = await lineBoxes();
    log(`390 G: the line at ${JSON.stringify(boxes.line)}, Allow at ${JSON.stringify(boxes.allow)}`);
    if (boxes.line === null || boxes.allow === null) throw new Error('no box');
    expect(boxes.line.y + boxes.line.height).toBeLessThanOrEqual(boxes.allow.y);
    await Bun.sleep(1_000);
    await doubleTap('Dismiss');
    expect(await page.locator('.fy-face__notice').count()).toBe(0);
    log(`390 G: Dismiss, double tap: taps that reached the app below: ${await out()}`);
    expect(await out()).toBe(0);
    // 2. Back to my look
    await lookOn();
    await normalLook();
    await Bun.sleep(1_000);
    await doubleTap('Back to my look');
    await page.locator('.fy-face__stage[data-shown]').waitFor({ timeout: 10_000 });
    log(`390 G: Back to my look, double tap: taps below: ${await out()}`);
    expect(await out()).toBe(0);
    // 3. Remove this look
    await normalLook();
    await Bun.sleep(1_000);
    await doubleTap('Remove this look');
    expect(await page.locator('.fy-face__notice').count()).toBe(0);
    const names = await page.evaluate(() => [...Object.keys(window.localStorage), ...Object.keys(window.sessionStorage)].filter(key => key.startsWith('fy.face.')));
    log(`390 G: Remove, double tap: taps below: ${await out()}; fy.face.* names left: ${JSON.stringify(names)}`);
    expect(await out()).toBe(0);
    expect(names).toEqual([]);
    const keyed = await readFile(keyFile, 'utf8').then(() => true, () => false);
    expect(keyed).toBe(false);
    await context.close();
  }, 400_000);
});

// ROUND H: a line of the PAGE (the frame's column of what came of an act: fixed, z 65, above the look) beside the look. Imitated by a column
// of the same marks and style; the real column arrives with the join. While the look is on: a line that comes takes no press for the wait; it
// is not lost after Normal look; and our line of the Normal look stands above it (elementFromPoint at its buttons is its own).
describe('a line of the page beside the look', () => {
  for (const height of [844, 430])
  test(`390 x ${height}: comes under the look: waits; stays after Normal look; stands BELOW the Normal look line, over no Allow`, async () => {
    const browser = await sharedChromium();
    const shell = await buildFaceFrame();
    const context = await browser.newContext({ ...sizes[0].options, viewport: { width: 390, height }, serviceWorkers: 'allow' });
    await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
    const page = await pair(context);
    const base = `http://127.0.0.1:${site.port}`;
    await page.goto(`${base}/d/${encodeURIComponent(daemonId)}`);
    await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
    await clearAsk(page, base);
    // The real permission card stands on the page below.
    await rm(path.join(daemon.root, 'permission-key.txt'), { force: true });
    await ok('POST', `/v1/ferrets/${chat}/send`, { message: 'please ask me now' });
    await page.locator('[data-permission-request]').first().waitFor({ timeout: 120_000 });
    await page.evaluate(value => {
      window.localStorage.setItem('fy.face.look.v1', value);
      window.sessionStorage.setItem('fy.face.shown.v1', '1');
    }, JSON.stringify({ file: PLAIN, off: false }));
    await page.reload();
    await page.locator('.fy-face__stage[data-shown]').waitFor({ timeout: 60_000 });
    await Bun.sleep(1_500);
    await page.evaluate(() => {
      const column = document.createElement('div');
      column.setAttribute('data-page-lines', '');
      column.style.cssText = 'position:fixed;left:0;right:0;top:56px;z-index:65;max-width:512px;margin:0 auto;pointer-events:none';
      document.body.append(column);
      (window as unknown as { __lineClicks: number }).__lineClicks = 0;
    });
    const addLine = () =>
      page.evaluate(() => {
        const line = document.createElement('div');
        line.setAttribute('data-page-line', 'refused');
        line.style.cssText = 'pointer-events:auto;height:140px;background:#fee;border:1px solid red';
        const button = document.createElement('button');
        button.textContent = 'Dismiss';
        button.id = 'fake-line-dismiss';
        button.style.cssText = 'width:100%;height:100%';
        button.addEventListener('click', () => { (window as unknown as { __lineClicks: number }).__lineClicks += 1; });
        line.append(button);
        document.querySelector('[data-page-lines]')?.append(line);
      });
    await addLine();
    const cover = await page.evaluate(() => document.querySelector('[data-fy-face-cover][data-scope="window"]') !== null);
    log(`390 H: a page line came while the look is on: our cover stands at once: ${cover}`);
    expect(cover).toBe(true);
    const spot = await page.locator('#fake-line-dismiss').boundingBox();
    if (spot === null) throw new Error('no box');
    const at = { x: Math.round(spot.x + spot.width / 2), y: Math.round(spot.y + spot.height / 2) };
    await page.mouse.click(at.x, at.y);
    const early = await page.evaluate(() => (window as unknown as { __lineClicks: number }).__lineClicks);
    log(`390 H: a real tap 100 ms after it came reached the line: ${early} times`);
    expect(early).toBe(0);
    await Bun.sleep(1_200);
    await page.mouse.click(at.x, at.y);
    const later = await page.evaluate(() => (window as unknown as { __lineClicks: number }).__lineClicks);
    log(`390 H: a tap after the wait reached the line: ${later} times`);
    expect(later).toBe(1);
    // Normal look: the line is still there, and our line of the Normal look is above it.
    await page.locator('.fy-face__normal').click();
    await page.locator('.fy-face__notice').waitFor({ timeout: 10_000 });
    await Bun.sleep(1_000);
    const stays = await page.locator('#fake-line-dismiss').count();
    const remove = await page.locator('.fy-face__notice button', { hasText: /^Remove this look$/ }).boundingBox();
    if (remove === null) throw new Error('no Remove box');
    const owner = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.fy-face__notice') !== null, {
      x: Math.round(remove.x + remove.width / 2),
      y: Math.round(remove.y + remove.height / 2),
    });
    log(`390x${height} H: after Normal look the page line stays: ${stays}; elementFromPoint at our Remove button is our line: ${owner}`);
    expect(stays).toBe(1);
    expect(owner).toBe(true);
    await page.screenshot({ path: `${SHOTS}/h-390x${height}-normal-look-line-and-page-line.jpg`, type: 'jpeg', quality: 78 });
    // Both WHOLE and not on each other: the page line begins below our line.
    const ours = await page.locator('.fy-face__notice').boundingBox();
    const theirs = await page.locator('[data-page-line]').boundingBox();
    const allow = await page.locator('[data-permission-option="1"]').boundingBox();
    const deny = await page.locator('[data-permission-option="3"]').boundingBox().catch(() => null);
    log(`390x${height} H: our line ${JSON.stringify(ours)}; the page line ${JSON.stringify(theirs)}; Allow ${JSON.stringify(allow)}; Deny ${JSON.stringify(deny)}`);
    if (ours === null || theirs === null) throw new Error('a box is missing');
    expect(theirs.y).toBeGreaterThanOrEqual(ours.y + ours.height);
    const clear = (box: { x: number; y: number; width: number; height: number } | null): boolean =>
      box === null || box.y >= theirs.y + theirs.height || box.y + box.height <= theirs.y;
    log(`390x${height} H: page line over Allow? ${!clear(allow)}; over Deny? ${!clear(deny)}`);
    expect(clear(allow)).toBe(true);
    expect(clear(deny)).toBe(true);
    await context.close();
  }, 300_000);
});
