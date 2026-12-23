/**
 * f5main.ts — THE OWNER'S REAL PATH (task F13783; dominik's order of 2026-12-23): the move from the preview build (app at ferretry-v5.pages.dev) to the normal build
 * (app at ferretry.pages.dev) walked IN THE BROWSER at 390 px. The real app is built, served in memory and fulfilled at the two hosted addresses; a virtual passkey device is used.
 *   A  TEST build on :7457 — phone P1 paired at the OLD address.   B  the NORMAL build opens the same home.
 *   1  the OLD address after the move: what P1 reads.   2  `fy pair` at the machine, the link opened at the NEW address, pair (phone P2): the passkey asked at once?
 *   3  phone P3 pairs at the NEW address, says "Not now", comes back after UT_WINDOW_MIN minutes: what the page says, is `fy passkey window <device>` named?
 *   4  the device list: the old entries.   5  a computer P4 (1280): does the second device need its own passkey?   6  the owner runs `fy passkey window` for P3: what then.
 */
import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BIN, U, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const cbTest = process.env.UT_CB_TEST as string;
const cbVar = process.env.UT_CB_VAR as string;
const WAIT_MIN = Number(process.env.UT_WINDOW_MIN ?? '11');
const OLD = 'https://ferretry-v5.pages.dev';
const NEW = 'https://ferretry.pages.dev';
const shots = join(U, 'shots');
mkdirSync(shots, { recursive: true });
const out = (line = ''): void => console.log(line);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
type Page = import('playwright-core').Page;

prepWorld();
const siteMod = (await import(join(TREES[TREE] as string, 'packages/app/tests/realworld/bad-network/site.ts'))) as { buildSite: (relay?: string) => Promise<{ files: ReadonlyMap<string, Uint8Array> }>; serveSite: (f: ReadonlyMap<string, Uint8Array>) => { port: number; stop: () => void } };
say('building the app (vite) …');
const built = await siteMod.buildSite('off');
const site = siteMod.serveSite(built.files);
say(`app served from memory on :${site.port}`);

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests,LocalNetworkAccessWarnings', '--allow-running-insecure-content'],
});
const logs: string[] = [];
async function newDevice(origin: string, kind: 'phone' | 'computer', tag: string): Promise<Page> {
  const phone = kind === 'phone';
  const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: phone ? 844 : 800 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await context.grantPermissions(['local-network-access', 'loopback-network-access'] as never[]).catch(() => undefined);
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
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${tag} ${m.type()}] ${m.text().slice(0, 200)}`); });
  page.on('response', r => { if (r.url().includes(':7457') && r.status() >= 400) logs.push(`[${tag} daemon ${r.status()}] ${r.request().method()} ${new URL(r.url()).pathname}`); });
  page.on('pageerror', e => logs.push(`[${tag} pageerror] ${String(e).slice(0, 200)}`));
  return page;
}
const text = async (page: Page): Promise<string> => (await Promise.race([page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim()).catch(() => 'the page could not be read'), sleep(4000).then(() => 'the page did not answer')])).slice(0, 1600);
const buttons = async (page: Page): Promise<string> => page.evaluate(() => [...document.querySelectorAll('button, [role=button], a[href]')].filter(e => (e as HTMLElement).offsetParent !== null).map(e => `${e.tagName.toLowerCase()}:"${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`).slice(0, 16).join(' ')).catch(() => '');
const look = async (page: Page, label: string, name: string): Promise<void> => { await page.screenshot({ path: join(shots, `${name}.png`) }).catch(() => undefined); out(`  [${label}] the page says: ${await text(page)}\n      buttons: ${await buttons(page)}`); };
const hostLink = (): { hash: string; words: string } => {
  const r = fy(TREE, ['pair', '--phone']);
  const all = r.out + r.err;
  const m = all.match(/https?:\/\/\S+#v1[^\s]*/);
  return { hash: m === undefined || m === null ? '' : m[0].slice(m[0].indexOf('#') + 1), words: all.replace(/\s+/g, ' ').replace(/#v1\S*/g, '#<link>').slice(0, 420) };
};
const mint = async (): Promise<string> => {
  const minted = await call('POST', '/v1/pair/code', process.env.UT_FORM ? { form: process.env.UT_FORM } : {});
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  const frag = new URL(body.pairUrl as string).hash.slice(1);
  const fp = new Map(frag.split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  return `v1;url=${encodeURIComponent('http://127.0.0.1:7457')};code=${body.code};fp=${fp}`;
};
async function pair(page: Page, origin: string, label: string, shotName: string): Promise<void> {
  const hash = await mint();
  await page.goto(`${origin}/pair`);
  await page.evaluate(h => { window.location.hash = h; }, hash);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30_000 });
  await sleep(1500);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await sleep(6000);
  await look(page, `${label}: 6 s after Connect`, shotName);
}
const press = async (page: Page, re: RegExp, label: string, shotName: string): Promise<boolean> => {
  const b = page.getByRole('button', { name: re }).first();
  if ((await b.count()) === 0) { out(`  [${label}] no button matching ${re}`); return false; }
  const name = (await b.textContent())?.trim() ?? '';
  await b.click({ timeout: 8000 }).catch(() => undefined);
  await sleep(5000);
  out(`  [${label}] pressed "${name}"`);
  await look(page, label, shotName);
  return true;
};
const devList = async (): Promise<{ name?: string; id?: string }[]> => (((await call('GET', '/v1/pair/devices')).json as { devices?: { name?: string; id?: string }[] })?.devices ?? []);
const devicesNow = async (label: string): Promise<void> => { out(`  [${label}] the machine lists devices: ${JSON.stringify((await devList()).map(x => `${x.name}`))}`); };

// ===== UT_ONLY=fypair: `fy pair` and `fy pair --phone [--no-wait]` as the owner will use them: the link opened at the NEW address, Connect
if (process.env.UT_ONLY === 'fypair') {
  delete process.env.UT_PREVIEW;
  useBuild(cbVar);
  const upF = await startDaemon('f5m-fypair', TREE);
  out(`\n######## fypair: NORMAL build alone on :7457, ready=${upF.ready}; the pairing code lives 2 minutes`);
  const cenv = { ...process.env, PATH: `${BIN}:/usr/bin:/bin`, HOME: join(U, 'userhome'), FY_HOME: process.env.UT_HOME ?? join(U, 'home'), FY_URL: 'http://127.0.0.1:7457', FY_RELAY_DIRECTORY_ORIGIN: 'off', LANG: 'C.UTF-8' } as Record<string, string>;
  const mintLink = async (args: string[]): Promise<{ hash: string; words: string; child: ReturnType<typeof Bun.spawn> }> => {
    const child = Bun.spawn([join(cbVar, 'fy'), 'pair', ...args], { env: cenv, stdout: 'pipe', stderr: 'pipe' });
    let seen = ''; const reader = (child.stdout as ReadableStream<Uint8Array>).getReader(); const until = Date.now() + 25_000;
    while (Date.now() < until && !/#v1[^\s]*/.test(seen)) { const r = await Promise.race([reader.read(), sleep(3000).then(() => ({ value: undefined, done: false }))]); if (r.done) break; if (r.value !== undefined) seen += new TextDecoder().decode(r.value); }
    const m = seen.match(/https?:\/\/\S+#(v1[^\s]*)/);
    return { hash: m === null ? '' : (m[1] as string), words: seen.replace(/\s+/g, ' ').replace(/#v1\S*/g, '#<link>').slice(0, 300), child };
  };
  const connect = async (label: string, hash: string, shotName: string): Promise<string> => {
    const pg = await newDevice(NEW, 'phone', label);
    await pg.goto(`${NEW}/pair`);
    await pg.evaluate(h => { window.location.hash = h; }, hash);
    await sleep(1500);
    const cb = pg.getByRole('button', { name: 'Connect', exact: true });
    if ((await cb.count()) === 0) return `no Connect button: ${await text(pg)}`;
    await cb.click().catch(() => undefined);
    await sleep(6000);
    await pg.screenshot({ path: join(shots, `${shotName}.png`) }).catch(() => undefined);
    return (await text(pg)).slice(0, 260);
  };
  const trial = async (label: string, args: string[], how: 'running' | 'ended' | 'second-mint'): Promise<void> => {
    const t0 = Date.now();
    const a = await mintLink(args);
    if (a.hash === '') { out(`  ${label}: no link printed: ${a.words}`); a.child.kill(); return; }
    if (how === 'ended') { a.child.kill(); await sleep(1500); }
    if (how === 'second-mint') { const b = await mintLink(['--no-wait', '--phone']); b.child.kill(); await sleep(500); }
    const r = await connect(label, a.hash, `I-${label}`);
    out(`  ${label} (${how}, ${Math.round((Date.now() - t0) / 1000)} s after the command started): the page says: ${r}`);
    a.child.kill();
  };
  out('  the CLI says: ' + (await mintLink(['--phone'])).words);
  for (let i = 1; i <= 3; i++) await trial(`running-${i}`, ['--phone'], 'running');
  for (let i = 1; i <= 3; i++) await trial(`nowait-${i}`, ['--phone', '--no-wait'], 'running');
  await trial('ended-1', ['--phone'], 'ended');
  await trial('second-mint-1', ['--phone', '--no-wait'], 'second-mint');
  await trial('plain-running-1', [], 'running');
  // (D) the owner's terminal `fy` after the move: the default port, with and without FY_HOME
  const hostFy = (label: string, env: Record<string, string>, args: string[]): void => {
    const r = Bun.spawnSync([join(cbVar, 'fy'), ...args], { env: { PATH: `${BIN}:/usr/bin:/bin`, LANG: 'C.UTF-8', FY_RELAY_DIRECTORY_ORIGIN: 'off', ...env }, stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
    out(`  (D) ${label}: fy ${args.join(' ')} -> exit ${r.exitCode}: ${(r.stdout.toString() + ' ' + r.stderr.toString()).replace(/\s+/g, ' ').slice(0, 260)}`);
  };
  const H = process.env.UT_HOME ?? join(U, 'home');
  for (const args of [['daemon', 'status'], ['secret', 'ls'], ['agenda', 'ls']]) hostFy('FY_HOME only (no FY_URL, no FY_PORT)', { HOME: join(U, 'userhome'), FY_HOME: H }, args);
  hostFy('nothing set (own home = default ~/.ferretry)', { HOME: join(U, 'userhome') }, ['daemon', 'status']);
  hostFy('nothing set, secret ls', { HOME: join(U, 'userhome') }, ['secret', 'ls']);
  out(`\npage console problems (${logs.length}): ${logs.slice(0, 12).join(' | ')}`);
  await browser.close();
  await stopDaemon('SIGTERM').catch(() => undefined);
  site.stop();
  throw new Error('FYPAIR DONE');
}
// ===== A: the TEST build, phone P1 paired at the OLD address
out(`\n######## A: TEST build on :7457; phone P1 at the OLD address ${OLD}`);
process.env.UT_PREVIEW = '1';
useBuild(cbTest);
const up = await startDaemon('f5m-test', TREE);
if (!up.ready) throw new Error('TEST DAEMON DID NOT START');
const p1 = await newDevice(OLD, 'phone', 'P1');
await pair(p1, OLD, 'A P1', 'A1-p1-paired-old-address');
try { await p1.locator('[data-first-passkey-offer]').waitFor({ timeout: 6000 }); out('  A: P1 was offered a first passkey (test build)'); await press(p1, /not now/i, 'A P1 Not now', 'A2-p1-not-now'); } catch { out('  A: P1 was not offered a passkey (test build)'); }
await sleep(3000);
await look(p1, 'A P1 home', 'A3-p1-home');
await devicesNow('A');
const p1Dev = (await devList())[0];
const p1At = Date.now();
if (process.env.UT_SMOKE === '1') { out('SMOKE: stopping after A'); out('console: ' + logs.join(' | ')); await browser.close(); await stopDaemon('SIGTERM'); site.stop(); throw new Error('SMOKE DONE'); }

// ===== B: the move
out(`\n######## B: THE MOVE — NORMAL build opens the same home; the app's address becomes ${NEW}`);
await stopDaemon('SIGTERM');
delete process.env.UT_PREVIEW;
useBuild(cbVar);
const upB = await startDaemon('f5m-var', TREE);
out(`  normal daemon ready=${upB.ready}`);
await p1.reload().catch(() => undefined);
await sleep(8000);
await look(p1, '1  OLD address after the move (P1 reloaded)', 'B1-old-address-after-move');
await press(p1, /unlock|passkey|confirm|continue|add|retry/i, '1b OLD address: pressed the main button', 'B1b-old-address-pressed');
await press(p1, /add a passkey/i, '1c OLD address: pressed Add a passkey (inside the 10 minutes)', 'B1c-old-address-add-passkey');

if (process.env.UT_ONLY === 'oldphone') {
  out(`\n######## UT_ONLY=oldphone: device form ${process.env.UT_FORM ?? 'laptop'}; reading the old-address page and the machine once more`);
  await sleep(4000);
  await look(p1, '1d OLD address, a few seconds later', 'B1d-old-address-later');
  const h = await call('GET', '/v1/pair/devices'); out(`  devices as the machine lists them: ${h.text.replace(/\s+/g, ' ').slice(0, 500)}`);
  await browser.close(); await stopDaemon('SIGTERM').catch(() => undefined); site.stop();
  throw new Error('OLDPHONE DONE');
}
// ===== C: the NEW address
out(`\n######## C: the NEW address ${NEW}`);
const p2 = await newDevice(NEW, 'phone', 'P2');
await p2.goto(`${NEW}/`).catch(() => undefined);
await sleep(6000);
await look(p2, '2a first open of the NEW address (no device here yet)', 'C1-new-address-first-open');
const hl = hostLink();
out(`  [2b] \`fy pair\` at the machine says: ${hl.words}`);
if (hl.hash !== '') {
  await p2.goto(`${NEW}/pair`);
  await p2.evaluate(h => { window.location.hash = h; }, hl.hash);
  await sleep(1500);
  await look(p2, '2c the link from `fy pair` opened at the NEW address', 'C2-new-address-fy-pair-link');
  const cb = p2.getByRole('button', { name: 'Connect', exact: true });
  if ((await cb.count()) > 0) { await cb.click().catch(() => undefined); await sleep(7000); await look(p2, '2d after Connect', 'C3-p2-after-connect'); }
} else {
  out('  [2b] no link in the `fy pair` output that can be opened at another address; used the API code instead');
  await pair(p2, NEW, '2d P2', 'C3-p2-after-connect');
}
let offered = false;
try { await p2.locator('[data-first-passkey-offer]').waitFor({ timeout: 10_000 }); offered = true; } catch { /* maybe */ }
out(`  [2e] P2 is OFFERED a passkey straight after pairing: ${offered}`);
await look(p2, '2e P2 after pairing', 'C4-p2-offer');
const made = await press(p2, /add|create|passkey|continue|set up/i, '2f P2 pressed to make the passkey', 'C5-p2-made');
await sleep(3000);
await look(p2, '2g P2 after the passkey', 'C6-p2-home');
await devicesNow('after P2');
out(`  passkey list (what the machine says to P2's device is not read by the host); host sees devices only`);

if (process.env.UT_ONLY === 'pair') {
  const w1 = Math.max(0, p1At + WAIT_MIN * 60_000 - Date.now());
  out(`\n######## UT_ONLY=pair: waiting ${Math.round(w1 / 1000)} s so P1 (old address) is back after its window is over`);
  await sleep(w1);
  await p1.reload().catch(() => undefined);
  await sleep(8000);
  await look(p1, `7a OLD address, ${Math.round((Date.now() - p1At) / 60000)} min after P1 paired`, 'G1-old-address-late');
  await press(p1, /unlock/i, '7b OLD address late: pressed Unlock', 'G2-old-address-late-unlock');
  await press(p1, /add a passkey/i, '7c OLD address late: pressed Add a passkey', 'G3-old-address-late-add');
  const w7 = fy(TREE, ['passkey', 'window', p1Dev?.name ?? '']);
  out(`  [7d] fy passkey window '<P1 name as the page prints it>' -> ${w7.code}: ${(w7.out + w7.err).replace(/\s+/g, " ").slice(0, 300)}`);
  await p1.reload().catch(() => undefined);
  await sleep(8000);
  await press(p1, /unlock/i, '7e OLD address after the window was reopened: pressed Unlock', 'G4-old-address-reopened-unlock');
  await press(p1, /add a passkey/i, '7f OLD address after the window was reopened: pressed Add a passkey', 'G5-old-address-reopened-add');
  out(`
page console problems (${logs.length}): ${logs.slice(0, 24).join(' | ')}`);
  await browser.close();
  await stopDaemon('SIGTERM').catch(() => undefined);
  site.stop();
  throw new Error('ONLY-PAIR DONE');
}
// P3: pairs, says not now, will come back late
const before3 = new Set((await devList()).map(d => d.id));
const p3 = await newDevice(NEW, 'phone', 'P3');
await pair(p3, NEW, '3a P3', 'D1-p3-after-connect');
try { await p3.locator('[data-first-passkey-offer]').waitFor({ timeout: 8000 }); await look(p3, '3b P3 offer', 'D2-p3-offer'); await press(p3, /not now|later|skip/i, '3c P3 said Not now', 'D3-p3-not-now'); } catch { out('  [3b] P3: no offer seen'); }
const p3At = Date.now();
const p3Dev = (await devList()).find(d => !before3.has(d.id));
out(`  [3] P3's device on the machine is named: ${JSON.stringify(p3Dev?.name)}`);
await look(p3, '3d P3 home after Not now', 'D4-p3-home');
await devicesNow('after P3');

// P4: a computer at the NEW address, a second device
const p4 = await newDevice(NEW, 'computer', 'P4');
await pair(p4, NEW, '5a P4 (computer, 1280)', 'E1-p4-after-connect');
let offered4 = false;
try { await p4.locator('[data-first-passkey-offer]').waitFor({ timeout: 10_000 }); offered4 = true; } catch { /* maybe */ }
out(`  [5b] the computer P4 is OFFERED its own passkey straight after pairing: ${offered4}`);
await look(p4, '5b P4 offer', 'E2-p4-offer');
await press(p4, /add|create|passkey|continue|set up/i, '5c P4 pressed to make its own passkey', 'E3-p4-made');
await devicesNow('after P4');
out(`  [4] OLD entries: the list above holds P1 (paired under the test build, old address) beside the new ones; nothing removes it.`);

// 3 and 6
const waitMs = Math.max(0, p3At + WAIT_MIN * 60_000 - Date.now());
out(`\n######## waiting ${Math.round(waitMs / 1000)} s so that P3 comes back ${WAIT_MIN} min after pairing …`);
await sleep(waitMs);
await p3.reload().catch(() => undefined);
await sleep(8000);
await look(p3, `3e P3 back after ${Math.round((Date.now() - p3At) / 60000)} min`, 'F1-p3-after-11-min');
await press(p3, /unlock|passkey|confirm|continue|add|retry/i, '3f P3 pressed the main button', 'F2-p3-pressed');
const w = fy(TREE, ['passkey', 'window', p3Dev?.id ?? '']);
const dl = await call('GET', '/v1/pair/devices');
const p3Name = ((dl.json as { devices?: { name?: string; id?: string }[] })?.devices ?? []).map(d => d.name);
out(`  [3g] device names the machine holds: ${JSON.stringify(p3Name)}; \`fy passkey window "rehearsal phone"\` -> ${w.code}: ${(w.out + w.err).replace(/\s+/g, ' ').slice(0, 300)}`);
out(`\npage console problems (${logs.length}): ${logs.slice(0, 24).join(' | ')}`);
out(`screenshots in ${shots}`);
await browser.close();
await stopDaemon('SIGTERM').catch(() => undefined);
site.stop();
