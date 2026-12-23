/**
 * f5page.ts <tree> — WHAT THE PERSON SEES (task F13783, fy5 -> fy rehearsal, row 2 + row 5). The REAL app of the tree is built, served in memory, and shown to headless
 * Chrome AT THE HOSTED ADDRESSES (https://ferretry-v5.pages.dev = the preview's address, https://ferretry.pages.dev = the normal one) by fulfilling those requests locally,
 * so the page's own origin is the real one and a (virtual, made-up) passkey device can be asked. 390 px wide, touch.
 * UT_VARIANT=normal|rc names the build that opens the home the TEST build made. Needs UT_CB_TEST, UT_CB_VAR, UT_PORT=7457.
 */
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BIN, HOME, U, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const TREE = process.argv[2] ?? 'f5-base';
const VARIANT = process.env.UT_VARIANT ?? 'normal';
const cbTest = process.env.UT_CB_TEST as string;
const cbVar = process.env.UT_CB_VAR as string;
const WAIT_MIN = Number(process.env.UT_WINDOW_MIN ?? '10.6');
const PREVIEW = 'https://ferretry-v5.pages.dev';
const NORMAL = 'https://ferretry.pages.dev';
const shots = join(U, 'shots');
mkdirSync(shots, { recursive: true });
const out = (line = ''): void => console.log(line);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };

prepWorld();
const siteMod = (await import(join(TREES[TREE] as string, 'packages/app/tests/realworld/bad-network/site.ts'))) as { buildSite: (relay?: string) => Promise<{ files: ReadonlyMap<string, Uint8Array> }>; serveSite: (f: ReadonlyMap<string, Uint8Array>) => { port: number; stop: () => void } };
say('building the app (vite) …');
const built = await siteMod.buildSite('off');
const site = siteMod.serveSite(built.files);
say(`app served from memory on :${site.port}`);

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const logs: string[] = [];
async function newPhone(origin: string): Promise<{ page: import('playwright-core').Page; context: import('playwright-core').BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await context.route(`${origin}/**`, async route => {
    const u = new URL(route.request().url());
    const r = await fetch(`http://127.0.0.1:${site.port}${u.pathname}${u.search}`, { headers: { 'accept-encoding': 'identity' } });
    const headers: Record<string, string> = {}; r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length'].includes(k)) headers[k] = v; });
    await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${origin.slice(8, 20)} ${m.type()}] ${m.text().slice(0, 200)}`); });
  page.on('response', r => { if (r.url().includes(':7457') && r.status() >= 400) logs.push(`[${origin.slice(8, 20)} daemon ${r.status()}] ${r.request().method()} ${new URL(r.url()).pathname}`); });
  page.on('pageerror', e => logs.push(`[pageerror] ${String(e).slice(0, 200)}`));
  return { page, context };
}
type Page = import('playwright-core').Page;
const text = async (page: Page): Promise<string> => (await Promise.race([page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim()).catch(() => 'the page could not be read'), sleep(4000).then(() => 'the page did not answer')])).slice(0, 1400);
const buttons = async (page: Page): Promise<string> => page.evaluate(() => [...document.querySelectorAll('button, [role=button], a[href]')].filter(e => (e as HTMLElement).offsetParent !== null).map(e => `${e.tagName.toLowerCase()}:"${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`).slice(0, 14).join(' ')).catch(() => '');
const shot = async (page: Page, name: string): Promise<void> => { await page.screenshot({ path: join(shots, `${name}.png`) }).catch(() => undefined); };
const mint = async (): Promise<string> => {
  const minted = await call('POST', '/v1/pair/code', {});
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  const frag = new URL(body.pairUrl as string).hash.slice(1);
  const fp = new Map(frag.split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  return `v1;url=${encodeURIComponent('http://127.0.0.1:7457')};code=${body.code};fp=${fp}`;
};
const say2 = async (page: Page, label: string, shotName: string): Promise<void> => { await shot(page, shotName); out(`  [${label}] page says: ${await text(page)}\n    buttons: ${await buttons(page)}`); };
async function pairPage(page: Page, origin: string, label: string): Promise<void> {
  const hash = await mint();
  await page.goto(`${origin}/pair`);
  await page.evaluate(h => { window.location.hash = h; }, hash);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30_000 });
  await sleep(1500);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await sleep(5000);
  await say2(page, `${label}: 5 s after Connect`, `${label}-1-after-connect`);
}

// ================= A: the TEST build, device paired at the preview address
out(`\n######## A: TEST build on :7457, the app at ${PREVIEW}`);
process.env.UT_PREVIEW = '1';
useBuild(cbTest);
const up = await startDaemon('f5p-test', TREE);
if (!up.ready) { out(`TEST DAEMON DID NOT START`); process.exit(2); }
const phone = await newPhone(PREVIEW);
await pairPage(phone.page, PREVIEW, 'A');
try { await phone.page.locator('[data-first-passkey-offer]').waitFor({ timeout: 8000 }); out('  A: the page offered a first passkey after pairing'); await say2(phone.page, 'A offer', 'A-2-offer'); await phone.page.getByRole('button', { name: 'Not now' }).click({ timeout: 5000 }); } catch { out('  A: no first-passkey offer appeared (test build)'); }
await sleep(3000);
await say2(phone.page, 'A: after pairing', 'A-3-home');
const pairedAt = Date.now();
const devs = await call('GET', '/v1/pair/devices');
const deviceId = String(((devs.json as { devices?: { id?: string }[] })?.devices ?? [])[0]?.id ?? '');
out(`  the daemon lists device ${deviceId.slice(0, 20)}…; health: ${(await call('GET', '/v1/health')).text.slice(0, 160)}`);

// ================= B: the VARIANT build opens the same home
out(`\n######## B: ${VARIANT.toUpperCase()} build opens the same home (same port, same folder)`);
await stopDaemon('SIGTERM');
delete process.env.UT_PREVIEW;
useBuild(cbVar);
const upB = await startDaemon('f5p-var', TREE);
out(`  ${VARIANT} daemon ready=${upB.ready}`);
await phone.page.reload().catch(() => undefined);
await sleep(7000);
await say2(phone.page, `B1 ${Math.round((Date.now() - pairedAt) / 1000)} s after pairing, preview-address page reloaded`, 'B1-in-window');
out(`  passkey status the machine gives the host: ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 260)}`);
const waitMs = Math.max(0, pairedAt + WAIT_MIN * 60_000 - Date.now());
out(`  waiting ${Math.round(waitMs / 1000)} s until the pairing's 10-minute window is over …`);
await sleep(waitMs);
await phone.page.reload().catch(() => undefined);
await sleep(7000);
out(`  passkey status the machine gives the host NOW: ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 260)}`);
await say2(phone.page, `B2 ${Math.round((Date.now() - pairedAt) / 1000)} s after pairing (window over)`, 'B2-after-window');
// press the first thing that offers an unlock / passkey
const press = async (page: Page, re: RegExp, label: string, shotName: string): Promise<boolean> => {
  const b = page.getByRole('button', { name: re }).first();
  if ((await b.count()) === 0) { out(`  [${label}] no button matching ${re}`); return false; }
  const name = (await b.textContent())?.trim() ?? '';
  await b.click({ timeout: 8000 }).catch(() => undefined);
  await sleep(5000);
  out(`  [${label}] pressed "${name}"`);
  await say2(page, label, shotName);
  return true;
};
await press(phone.page, /unlock|passkey|confirm|continue|add/i, 'B3 pressed the passkey button (window over)', 'B3-press');
// the host's way in
out(`\n######## the HOST at the machine`);
const pk = fy(TREE, ['passkey', '--help']); out(`  fy passkey --help: ${(pk.out + pk.err).replace(/\s+/g, ' ').slice(0, 500)}`);
const w = fy(TREE, ['passkey', 'window', deviceId]); out(`  fy passkey window <device> -> ${w.code}: ${(w.out + w.err).replace(/\s+/g, ' ').slice(0, 400)}`);
out(`  passkey status now: ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 260)}`);
await phone.page.reload().catch(() => undefined);
await sleep(7000);
await say2(phone.page, 'B4 after the window was reopened at the machine', 'B4-after-window-reopened');
await press(phone.page, /unlock|passkey|confirm|continue|add/i, 'B5 pressed the passkey button (window reopened)', 'B5-press');
await sleep(4000);
await say2(phone.page, 'B6 after the passkey try', 'B6-after');
out(`  passkey status after: ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 260)}`);

// ================= C: the other address (a second address served by the front)
const OTHER = VARIANT === 'rc' ? NORMAL : NORMAL;
out(`\n######## C: the app at ${OTHER} (a different address: new storage, no device key)`);
const phone2 = await newPhone(OTHER);
await phone2.page.goto(`${OTHER}/`).catch(() => undefined);
await sleep(6000);
await say2(phone2.page, 'C1 first open at the other address', 'C1-other-address-first-open');
await pairPage(phone2.page, OTHER, 'C2');
try { await phone2.page.locator('[data-first-passkey-offer]').waitFor({ timeout: 10_000 }); out('  C: after pairing the page OFFERS a first passkey'); await say2(phone2.page, 'C offer', 'C3-offer'); await press(phone2.page, /add|create|passkey|continue/i, 'C4 pressed to make the passkey', 'C4-made'); } catch { out('  C: no first-passkey offer'); }
await sleep(3000);
await say2(phone2.page, 'C5 after pairing/passkey', 'C5-home');
out(`  passkey status: ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 300)}`);
out(`  devices: ${(await call('GET', '/v1/pair/devices')).text.replace(/\s+/g, ' ').slice(0, 400)}`);
out(`\npage console problems (${logs.length}): ${logs.slice(0, 20).join(' | ')}`);
out(`screenshots in ${shots}`);
await browser.close();
await stopDaemon('SIGTERM').catch(() => undefined);
site.stop();
process.exit(0);
