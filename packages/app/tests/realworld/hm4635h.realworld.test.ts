/**
 * H 4635 NEW SHA 2a716c39 passkey (scratch, made-up values): remove a login that runtimes still use, in a REAL Chrome over the real in-process daemon.
 * Untouched pickers -> the check button is off; pressing it (forced) stages nothing; Keep it / Cancel changes nothing by hash;
 * choices -> staged sentences; the red button; the files before/after.
 */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
let world: World;
let page: Page;
const SITE = 'https://ferretry.pages.dev';
const WIDTH = Number(process.env.H_WIDTH ?? '390');
const say = (line: string): void => console.log(line);
const money = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** sha256 of every file under a folder, by relative path (names only in the report). */
const hashDir = async (root: string, skip: RegExp): Promise<Map<string, string>> => {
  const into = new Map<string, string>();
  const rec = async (dir: string): Promise<void> => {
    let names: string[] = [];
    try { names = await readdir(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      if (skip.test(p.slice(root.length))) continue;
      const s = await stat(p).catch(() => undefined);
      if (s === undefined) continue;
      if (s.isDirectory()) await rec(p);
      else into.set(p.slice(root.length), createHash('sha256').update(await readFile(p).catch(() => Buffer.from(''))).digest('hex').slice(0, 10));
    }
  };
  await rec(root);
  return into;
};
const SKIP = /(^|\/)(logs|run|tmp|cache|terminals|\.git|node_modules|usage|tails|gate|kernel|ferrets)(\/|$)|\.(sock|pid|log|lock|sqlite|sqlite-wal|sqlite-shm)$|state\.json$/;
const diff = (a: Map<string, string>, b: Map<string, string>): string => {
  const ch = [...b].filter(([k, v]) => a.has(k) && a.get(k) !== v).map(([k]) => k);
  const ad = [...b.keys()].filter(k => !a.has(k));
  const rm = [...a.keys()].filter(k => !b.has(k));
  return `changed ${ch.length} [${ch.slice(0, 8).join(', ')}], added ${ad.length} [${ad.slice(0, 8).join(', ')}], removed ${rm.length} [${rm.slice(0, 8).join(', ')}]`;
};
const snap = async (): Promise<Map<string, string>> => {
  const m = new Map<string, string>();
  for (const sub of ['config', 'fleet']) for (const [k, v] of await hashDir(join(world.daemon.home, sub), SKIP)) m.set(sub + k, v);
  return m;
};

const CBIN = process.env.H_CBIN as string;
const fyRun = (args: string[], input?: string): { code: number; out: string } => {
  const r = Bun.spawnSync([join(CBIN, 'fy'), ...args], { env: { PATH: '/usr/bin:/bin', HOME: world.daemon.home + '-userhome', FY_HOME: world.daemon.home, FY_URL: world.daemon.url, TERM: 'xterm-256color' }, stdin: input === undefined ? 'ignore' : Buffer.from(input), stdout: 'pipe', stderr: 'pipe' });
  return { code: r.exitCode ?? -1, out: money(r.stdout.toString() + ' ' + r.stderr.toString()) };
};
beforeAll(async () => {
  const cdir = join(tmpdir(), 'h4635-claude-' + process.pid); await mkdir(cdir, { recursive: true }); await symlink('/home/kirin/updtest/cc/node_modules/.bin/claude', join(cdir, 'claude')); process.env.PATH = cdir + ':' + (process.env.PATH ?? '/usr/bin:/bin');
  world = await startWorld({ seed: 4635, board: false, daemonBinary: join(CBIN, 'fyd') });
  say(`daemon home config: ${(await readdir(join(world.daemon.home, 'config')).catch(() => [])).join(', ')}`);
  say(`secret set -> ${fyRun(['secret', 'set', 'H_MADE_UP_KEY'], 'made-up-key-value-0000').out.slice(0, 120)}`);
  for (const id of ['cc-a', 'cc-b', 'cc-c', 'cc-x']) {
    const r = fyRun(['login', 'add', 'claude-code', '--id', id, '--preset', id === 'cc-x' ? 'litellm' : 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:H_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:1/x-${id}`, '--env', `ANTHROPIC_MODEL=model-of-${id}`]);
    say(`login ${id} -> ${r.code} ${r.code === 0 ? '' : r.out.slice(0, 200)}`);
  }
  for (const [name, login] of [['ra1', 'cc-a'], ['ra2', 'cc-a'], ['rb1', 'cc-b']] as const) {
    const r = fyRun(['runtime', 'add', name, '--login', login, '--profile', 'ferretry-claude', '--yes', '--add-another']);
    say(`runtime ${name} -> ${r.code} ${r.code === 0 ? '' : r.out.slice(0, 200)}`);
  }
  say(`runtimes: ${fyRun(['runtime', 'ls']).out.slice(0, 700)}`);
  const target = await world.pairTarget();
  const made = await world.phone({ hosted: true });
  page = made.page;
  cdp = await made.context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const added = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } }) as { authenticatorId: string };
  authId = added.authenticatorId;
  await page.setViewportSize({ width: WIDTH, height: WIDTH >= 1000 ? 900 : 844 });
  await page.goto(`${SITE}/pair`);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment.replace(encodeURIComponent(world.daemonOrigin), encodeURIComponent(world.daemon.url)));
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 }).catch(async e => { say('PAIRING PAGE TEXT: ' + money(await page.locator('body').innerText()).slice(0, 600)); throw e; });
  if (await offer.isVisible()) { say('FIRST PASSKEY OFFER: ' + money(await offer.innerText()).slice(0, 300)); const btn = offer.getByRole('button').filter({ hasNotText: /Not now/ }).first(); say('pressing: ' + money(await btn.innerText())); await btn.click(); await page.waitForTimeout(6000); say('after the offer: ' + money(await page.locator('body').innerText()).slice(0, 200)); }
  say('AFTER OFFER: authenticator holds ' + await creds() + '; page text: ' + money(await page.locator('body').innerText()).slice(0, 500));
  say('PASSKEYS: ' + money((await world.adminCall('GET', '/v1/passkeys')).text).slice(0, 300));
  await page.waitForTimeout(2000);
});
afterAll(async () => { await world?.stop(); });


let cdp: { send: (m: string, p?: object) => Promise<unknown> };
let authId = '';
const cancelNext = async (pg: Page): Promise<void> => { await pg.evaluate(() => { const o = navigator.credentials.get.bind(navigator.credentials); navigator.credentials.get = async () => { navigator.credentials.get = o; throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'); }; }); };
const creds = async (): Promise<string> => { const r = (await cdp.send('WebAuthn.getCredentials', { authenticatorId: authId })) as { credentials: { signCount: number }[] }; return `${r.credentials.length} credential(s), sign count ${r.credentials.reduce((n, c) => n + c.signCount, 0)}`; };
const setVerified = async (ok: boolean): Promise<void> => { await cdp.send('WebAuthn.setUserVerified', { authenticatorId: authId, isUserVerified: ok }); };
const alertsOf = async (pg: Page): Promise<string> => (await pg.locator('[role="alert"], [data-change-refusal], [data-disable-note], [data-runtime-actions-refused], [data-passkey-bar]').allInnerTexts()).map(money).filter(x => x !== '').join(' || ').slice(0, 900);
const auditCount = async (): Promise<string> => { const r = await world.adminCall('GET', '/v1/audit?limit=400'); const m = r.text.match(/"event":"[a-z.\-]*(?:config|fleet|runtime|credential)[a-z.\-]*"/g) ?? []; const by = new Map<string, number>(); for (const x of m) by.set(x, (by.get(x) ?? 0) + 1); return `HTTP ${r.status}: ${[...by].map(([k, v]) => k.slice(9, -1) + '×' + v).join(', ')}`; };

test.skip('4635 passkey walk old', async () => {
  const url = `${SITE}/d/${encodeURIComponent(world.daemonId)}/settings/logins`;
  const body = async (): Promise<string> => money(await page.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  await page.goto(url); await page.waitForTimeout(4000);
  await page.getByText('cc-a', { exact: false }).first().click().catch(() => undefined); await page.waitForTimeout(1500);
  const s0 = await snap(); const rt0 = rt();
  await page.locator('[data-login-remove-ask]').first().click(); await page.waitForTimeout(2500);
  say(`A. UNTOUCHED: pickers ${await page.locator('[data-login-remove-runtime]').count()}; Check disabled: ${await page.locator('[data-login-remove-check]').first().isDisabled()}; red button present: ${await page.locator('button:has-text("Remove login")').count()}`);
  const pick = async (name: string, label: RegExp): Promise<void> => { await page.locator(`[data-login-remove-runtime="${name}"] [data-select-box]`).first().click(); await page.waitForTimeout(500); await page.locator('[role="option"]').filter({ hasText: label }).first().click(); await page.waitForTimeout(500); };
  const choose = async (): Promise<void> => { await pick('ra1', /Move to/); await pick('ra2', /Remove it/); await pick('cc-a', /Remove it/); const trig = page.locator('[data-login-remove-default] [data-select-box]').first(); if (await trig.count() > 0) { await trig.click(); await page.waitForTimeout(500); await page.locator('[role="option"]').filter({ hasNotText: /^Choose/ }).first().click(); await page.waitForTimeout(800); } };
  await choose();
  await page.locator('[data-login-remove-check]').first().click(); await page.waitForTimeout(4000);
  const staged = money(await page.locator('[data-login-remove-in-use]').first().innerText());
  say(`B. STAGED PAGE: ${staged.slice(0, 1500)}`);
  say(`B. mentions passkey before the press: ${/passkey/i.test(await body())}; red button text: ${money(await page.locator('button:has-text("Remove login")').first().innerText())}; its box: ${JSON.stringify(await page.locator('button:has-text("Remove login")').first().boundingBox())}`);
  say(`B. FILES after staging: ${diff(s0, await snap())}; runtimes same: ${rt() === rt0}`);
  const trace: string[] = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) trace.push(`console ${m.type()}: ${m.text().slice(0, 220)}`); });
  page.on('pageerror', e => trace.push(`pageerror: ${String(e).slice(0, 220)}`));
  page.on('response', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/v1/')) trace.push(`${r.status()} ${r.request().method()} ${u.pathname}`); });
  const red = (): ReturnType<Page['locator']> => page.locator('button:has-text("Remove login")').first();
  // C. Cancel in the passkey dialog = the authenticator refuses (user verification fails)
  if (process.env.H_NOCANCEL !== '1') await cancelNext(page);
  trace.length = 0;
  await red().click(); await page.waitForTimeout(9000);
  say(`C. requests/console during the press: ${trace.join(' | ').slice(0, 1400)}`);
  say(`C. authenticator now: ${await creds()}`);
  say(`C. CANCEL IN PASSKEY WINDOW: alerts/bar: ${await alertsOf(page)}; still staged (red button present): ${await page.locator('button:has-text("Remove login")').count() > 0}; staged text still there: ${(await page.locator('[data-login-remove-in-use]').count()) > 0}; FILES: ${diff(s0, await snap())}; runtimes same: ${rt() === rt0}`);
  say(`C. audit: ${await auditCount()}`);
  await setVerified(true);
  // E. a file changed at the machine between staging and confirm
  const ra2 = join(world.daemon.home, 'config', 'runtimes', 'ra2.yaml');
  await writeFile(ra2, (await readFile(ra2, 'utf8')) + '# touched at the machine between staging and confirm\n');
  const s1 = await snap();
  await red().click(); await page.waitForTimeout(9000);
  say(`E. FILE CHANGED AT THE MACHINE, then confirm: alerts: ${await alertsOf(page)}; page text: ${(await body()).replace(/^.*Online /, '').slice(0, 700)}; FILES since the touch: ${diff(s1, await snap())}; runtimes same: ${rt() === rt0}`);
  // re-stage from scratch for the real confirm
  await page.goto(url); await page.waitForTimeout(3500);
  await page.getByText('cc-a', { exact: false }).first().click().catch(() => undefined); await page.waitForTimeout(1500);
  await page.locator('[data-login-remove-ask]').first().click(); await page.waitForTimeout(2500);
  await choose(); await page.locator('[data-login-remove-check]').first().click(); await page.waitForTimeout(4000);
  say(`E2. re-staged: ${money(await page.locator('[data-login-remove-in-use]').first().innerText()).slice(0, 400)}`);
  const s2 = await snap(); const aud0 = await auditCount();
  // D. confirm, pressed twice at once
  const box = await red().boundingBox();
  await Promise.all([page.mouse.click((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2), page.mouse.click((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2)]);
  for (let i = 0; i < 20 && rt() === rt0; i++) await page.waitForTimeout(1500);
  await page.waitForTimeout(4000);
  say(`D. CONFIRM (double press): alerts: ${await alertsOf(page)}; FILES: ${diff(s2, await snap())}; runtimes after: ${rt().slice(0, 500)}`);
  say(`D. audit before/after: ${aud0}  ->  ${await auditCount()}`);
  say(`D. last page: ${(await body()).replace(/^.*Online /, '').slice(0, 600)}`);
  // do the runtimes start? run the moved runtime's wrapper (real claude --version)
  const env = { PATH: '/home/kirin/updtest/cc/node_modules/.bin:/usr/bin:/bin', HOME: world.daemon.home + '-userhome', FY_HOME: world.daemon.home, TERM: 'xterm' };
  for (const name of ['ra1', 'rb1']) { const w = join(world.daemon.home, 'fleet', 'bin', name); const r = Bun.spawnSync([w, '--version'], { env, stdin: 'ignore' }); say(`D. wrapper ${name} --version -> exit ${r.exitCode}: ${money(r.stdout.toString() + ' ' + r.stderr.toString()).slice(0, 160)}`); }
});

const stepUp = async (pg: Page, label: string): Promise<void> => {
  await pg.waitForTimeout(2500);
  const dlg = pg.locator('[data-step-up-dialog]').first();
  const n = await pg.locator('[data-step-up-dialog]').count();
  const box = n > 0 ? await dlg.boundingBox() : null;
  const failure = money(await pg.locator('[data-step-up-failure]').first().innerText().catch(() => '(none)'));
  const top = n > 0 ? await pg.evaluate(() => { const d = document.querySelector('[data-step-up-dialog]') as HTMLElement; const c = d.querySelector('[data-step-up-confirm]') as HTMLElement | null; const r = (c ?? d).getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e !== null && d.contains(e); }) : false;
  const vp = pg.viewportSize();
  say(`${label}: step-up window present ${n}; its box ${JSON.stringify(box)} in viewport ${JSON.stringify(vp)}; on top at its confirm button: ${top}; red sentence: ${failure}; window text: ${money(await dlg.innerText().catch(() => '')).slice(0, 360)}; buttons: confirm ${await pg.locator('[data-step-up-confirm]').count()} (${money(await pg.locator('[data-step-up-confirm]').first().innerText().catch(() => '-'))}) cancel ${await dlg.getByRole('button', { name: /Cancel/ }).count()}`);
};

test('4635 passkey, cancel and confirm again (login removal)', async () => {
  const url = `${SITE}/d/${encodeURIComponent(world.daemonId)}/settings/logins`;
  const body = async (): Promise<string> => money(await page.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  await page.goto(url); await page.waitForTimeout(4000);
  await page.getByText('cc-a', { exact: false }).first().click().catch(() => undefined); await page.waitForTimeout(1500);
  const s0 = await snap(); const rt0 = rt();
  await page.locator('[data-login-remove-ask]').first().click(); await page.waitForTimeout(2500);
  const pick = async (name: string, label: RegExp): Promise<void> => { await page.locator(`[data-login-remove-runtime="${name}"] [data-select-box]`).first().click(); await page.waitForTimeout(500); await page.locator('[role="option"]').filter({ hasText: label }).first().click(); await page.waitForTimeout(500); };
  const choose = async (): Promise<void> => { await pick('ra1', /Move to/); await pick('ra2', /Remove it/); await pick('cc-a', /Remove it/); const trig = page.locator('[data-login-remove-default] [data-select-box]').first(); if (await trig.count() > 0) { await trig.click(); await page.waitForTimeout(500); await page.locator('[role="option"]').filter({ hasNotText: /^Choose/ }).first().click(); await page.waitForTimeout(800); } };
  say(`A. UNTOUCHED: pickers ${await page.locator('[data-login-remove-runtime]').count()}; Check disabled: ${await page.locator('[data-login-remove-check]').first().isDisabled()}`);
  await choose(); await page.locator('[data-login-remove-check]').first().click(); await page.waitForTimeout(4000);
  say(`B. STAGED PAGE: ${money(await page.locator('[data-login-remove-in-use]').first().innerText()).slice(0, 700)}; FILES ${diff(s0, await snap())}`);
  const red = (): ReturnType<Page['locator']> => page.locator('button:has-text("Remove login")').first();
  const trace: string[] = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) trace.push(`console ${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('response', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/v1/')) trace.push(`${r.status()} ${r.request().method()} ${u.pathname}`); });
  const panelBtns = async (): Promise<string> => (await page.locator('[data-login-remove-in-use] button, [data-login-remove] button').allInnerTexts()).map(money).filter(x => x !== '').join(' | ');
  const auditN = async (): Promise<number> => (fyRun(['daemon', 'audit']).out.match(/config|runtime|login|credential/gi) ?? []).length;
  const win = (): ReturnType<Page['locator']> => page.locator('[data-step-up-dialog]').first();
  // C0: press the red button: the app's own window opens (nothing written, browser passkey not asked yet)
  await red().click(); await stepUp(page, 'C0 after the press (before any passkey)');
  say(`C0 buttons on the page behind: ${await panelBtns()}; audit lines ${await auditN()}; FILES ${diff(s0, await snap())}`);
  // C1: confirm in the window, the browser passkey is closed
  await cancelNext(page); trace.length = 0;
  await win().locator('[data-step-up-confirm]').click(); await stepUp(page, 'C1 browser passkey cancelled (window after Use passkey)');
  for (const sec of [10, 20, 40]) { await page.waitForTimeout(sec === 10 ? 8000 : sec === 20 ? 10000 : 20000); say(`C1 after ${sec} s: window present ${await page.locator('[data-step-up-dialog]').count()}; failure sentence: ${money(await page.locator('[data-step-up-failure]').first().innerText().catch(() => '(none)')).slice(0, 200)}; buttons on the page: ${await panelBtns()}; FILES ${diff(s0, await snap())}; audit lines ${await auditN()}`); }
  say(`C1 trace (sealed session: page-level /v1 calls are not visible): ${trace.join(' | ').slice(0, 300)}`);
  await page.screenshot({ path: '/tmp/h4635-stepup-failed.png' }).catch(() => undefined);
  // C2: ITS Cancel
  await win().getByRole('button', { name: /Cancel/ }).first().click(); await page.waitForTimeout(2500);
  say(`C2 after ITS Cancel: window present ${await page.locator('[data-step-up-dialog]').count()}; buttons now: ${await panelBtns()}; page sentence: ${await alertsOf(page)}; FILES ${diff(s0, await snap())}; runtimes same ${rt() === rt0}`);
  say(`C2b red button present after Cancel: ${await red().count()}; exact sentences on the page: ${(await page.locator('[role="status"], [role="alert"], [data-change-refusal], [data-step-up-note]').allInnerTexts()).map(money).join(' || ').slice(0, 500)}; has the sentence "Nothing was changed, because it was not confirmed with a passkey.": ${(await body()).includes('Nothing was changed, because it was not confirmed with a passkey.')}`);
  const restage = async (): Promise<void> => { if (await red().count() === 0) { await page.locator('[data-login-remove-check]').first().click(); await page.waitForTimeout(4000); } };
  await restage();
  say(`C3 staged for the real confirm: red button present ${await red().count()}`);
  if (process.env.H_ONLY === 'e') {
    const ra2 = join(world.daemon.home, 'config', 'runtimes', 'ra2.yaml');
    const before = await readFile(ra2, 'utf8'); say(`E0 ra2.yaml before: ${money(before).slice(0, 300)}`);
    const after = before.replace(/(^|\n)profile:\s*\S+/, '$1profile: ferretry-claude-pinned-claude-opus-5-6');
    await writeFile(ra2, after === before ? before + '\nlabel: changed at the machine\n' : after);
    say(`E1 ra2.yaml after the machine change: ${money(await readFile(ra2, 'utf8')).slice(0, 300)}`);
    const sE = await snap(); const kE = await creds();
    await red().click(); await stepUp(page, 'E2 window');
    await win().locator('[data-step-up-confirm]').click(); await page.waitForTimeout(9000);
    say(`E3 result: signs ${kE} -> ${await creds()}; windows ${await page.locator('[data-step-up-dialog]').count()}; red buttons ${await red().count()}; panel buttons: ${await panelBtns()}; sentences: ${await alertsOf(page)}; FILES since the machine change: ${diff(sE, await snap())}; runtimes same: ${rt() === rt0}`);
    return;
  }
  // D: pressed twice at once, watched second by second
  const sD = await snap(); const kD = await creds();
  const bx = await red().boundingBox(); const px = (bx?.x ?? 0) + (bx?.width ?? 0) / 2; const py = (bx?.y ?? 0) + (bx?.height ?? 0) / 2;
  const watchD = async (label: string): Promise<void> => say(`D ${label}: windows ${await page.locator('[data-step-up-dialog]').count()}; red buttons ${await red().count()} ("${money(await red().innerText().catch(() => '-'))}"); panel buttons: ${await panelBtns()}; sentences: ${await alertsOf(page)}; signs ${await creds()}; FILES ${diff(sD, await snap())}`);
  await red().scrollIntoViewIfNeeded(); await red().dblclick({ delay: 0 });
  for (const ms of [500, 1500, 3000]) { await page.waitForTimeout(ms === 500 ? 500 : ms === 1500 ? 1000 : 1500); await watchD('after ' + ms + ' ms'); }
  if (process.env.H_ONLY === 'd') {
    if (await page.locator('[data-step-up-confirm]').count() > 0) { await page.locator('[data-step-up-confirm]').first().click(); await page.waitForTimeout(8000); await watchD('after Use passkey'); }
    // and a plain single press for comparison when the window is gone and a red button is back
    await watchD('end');
    return;
  }
  const k0 = await creds(); const s1 = await snap(); const au0 = await auditN();
  // C4: confirm again with a working passkey
  await win().locator('[data-step-up-confirm]').click();
  for (let i = 0; i < 20 && rt() === rt0; i++) await page.waitForTimeout(1500);
  await page.waitForTimeout(4000);
  say(`C4 confirm with a working passkey: authenticator ${k0} -> ${await creds()}; window present ${await page.locator('[data-step-up-dialog]').count()}; audit lines ${au0} -> ${await auditN()}; FILES ${diff(s1, await snap())}; runtimes after: ${rt().slice(0, 500)}`);
  say(`C4 last page: ${(await body()).replace(/^.*Online /, '').slice(0, 500)}`);
  say(`C4 audit: ${await auditCount()}`);
  const env = { PATH: '/home/kirin/updtest/cc/node_modules/.bin:/usr/bin:/bin', HOME: world.daemon.home + '-userhome', FY_HOME: world.daemon.home, TERM: 'xterm' };
  for (const name of ['ra1', 'rb1']) { const w = join(world.daemon.home, 'fleet', 'bin', name); const r = Bun.spawnSync([w, '--version'], { env, stdin: 'ignore' }); say(`C4 wrapper ${name} --version -> exit ${r.exitCode}: ${money(r.stdout.toString() + ' ' + r.stderr.toString()).slice(0, 120)}`); }
});

const signs = async (): Promise<number> => { const r = (await cdp.send('WebAuthn.getCredentials', { authenticatorId: authId })) as { credentials: { signCount: number }[] }; return r.credentials.reduce((n, c) => n + c.signCount, 0); };
(process.env.H_ONLY ? test.skip : test)('4635 runtimes tab presses', async () => {
  const base = `${SITE}/d/${encodeURIComponent(world.daemonId)}/settings`;
  const bodyText = async (): Promise<string> => money(await page.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  const menuItem = async (name: string, label: RegExp): Promise<void> => {
    const direct = page.locator(`[data-runtime-${label.source.toLowerCase().replace(/[^a-z]/g, '')}="${name}"]`).first();
    if (await direct.count() > 0 && await direct.isVisible().catch(() => false)) { await direct.click(); return; }
    await page.locator(`[data-runtime-actions="${name}"]`).first().click(); await page.waitForTimeout(700);
    await page.getByRole('menuitem', { name: label }).first().click();
  };
  const one = async (label: string, act: () => Promise<void>): Promise<void> => {
    const s0 = await snap(); const r0 = rt(); const k0 = await signs();
    try { await act(); } catch (e) { say(`${label}: could not press: ${String(e).slice(0, 140)}`); }
    await page.waitForTimeout(6000);
    say(`${label}: passkey uses (sign count) ${k0} -> ${await signs()}; alerts: ${await alertsOf(page)}; files ${diff(s0, await snap())}; runtimes changed: ${rt() !== r0}`);
  };
  await page.goto(`${base}/runtimes`); await page.waitForTimeout(4000);
  say(`RT0 runtimes now: ${rt().slice(0, 400)}`);
  await one('F1 RENAME ra1 -> ra1b', async () => { await menuItem('ra1', /Rename/); await page.waitForTimeout(800); await page.locator('[data-runtime-rename-input]').first().fill('ra1b'); await page.locator('[data-runtime-rename-save]').first().click(); });
  await page.goto(`${base}/runtimes`); await page.waitForTimeout(3000);
  await one('F2 SWITCH OFF rb1', async () => { await page.locator('[data-disable-switch="rb1"] [data-disable-toggle]').first().click(); await page.waitForTimeout(800); const det = page.locator('[data-disable-details="rb1"]').first(); const inp = det.locator('input, textarea').first(); if (await inp.count() > 0) await inp.fill('walk: off for a test'); await det.locator('button:has-text("Switch off")').first().click(); });
  await page.goto(`${base}/runtimes`); await page.waitForTimeout(3000);
  await one('F3 SWITCH ON rb1', async () => { await page.locator('[data-disable-switch="rb1"] [data-disable-toggle]').first().click(); });
  await page.goto(`${base}/runtimes`); await page.waitForTimeout(3000);
  // single Remove with the passkey window cancelled, then pressed again
  const openRemove = async (name: string): Promise<void> => { await menuItem(name, /Remove/); await page.waitForTimeout(3500); };
  const dlgRemove = (name: string) => page.locator('[data-runtime-dialog]').first().locator(`button:has-text("Remove ${name}")`).first();
  await openRemove('rb1');
  say(`G0 REMOVE DIALOG rb1: ${money(await page.locator('[data-runtime-dialog]').first().innerText().catch(() => '')).slice(0, 500)}; button box ${JSON.stringify(await dlgRemove('rb1').boundingBox())}`);
  const wins = (): ReturnType<Page['locator']> => page.locator('[data-step-up-dialog]').first();
  await dlgRemove('rb1').click(); await stepUp(page, 'G0 after pressing Remove rb1 (before any passkey)');
  say(`G0 runtimes unchanged: ${rt().includes('rb1 Claude')}`);
  await cancelNext(page);
  await wins().locator('[data-step-up-confirm]').click(); await stepUp(page, 'G1 browser passkey cancelled');
  for (const sec of [10, 20, 40]) { await page.waitForTimeout(sec === 10 ? 8000 : sec === 20 ? 10000 : 20000); say(`G1 after ${sec} s: window present ${await page.locator('[data-step-up-dialog]').count()}; failure: ${money(await page.locator('[data-step-up-failure]').first().innerText().catch(() => '(none)')).slice(0, 160)}; Remove button: "${money(await dlgRemove('rb1').innerText().catch(() => '(none)'))}"; rb1 still there ${rt().includes('rb1 Claude')}`); }
  await wins().getByRole('button', { name: /Cancel/ }).first().click(); await page.waitForTimeout(2500);
  say(`G2 after ITS Cancel: window present ${await page.locator('[data-step-up-dialog]').count()}; runtime dialog ${await page.locator('[data-runtime-dialog]').count()}; Remove button "${money(await dlgRemove('rb1').innerText().catch(() => '(none)'))}" disabled=${await dlgRemove('rb1').isDisabled().catch(() => 'n/a')}; sentence: ${await alertsOf(page)}; rb1 still there ${rt().includes('rb1 Claude')}`);
  await dlgRemove('rb1').click(); await stepUp(page, 'G3 second press');
  const gk = await creds();
  await one('G4 confirm with a working passkey', async () => { await wins().locator('[data-step-up-confirm]').click(); });
  say(`G4 authenticator ${gk} -> ${await creds()}; rb1 gone: ${!rt().includes('rb1 Claude')}; runtimes: ${rt().slice(0, 300)}`);
  // E: a file changed at the machine between staging (dialog open) and confirm: a REAL content change of a document in the set
  const target = rt().includes('ra1b') ? 'ra1b' : 'cc-c';
  await menuItem(target, /Remove/); await page.waitForTimeout(3500);
  const dlgE = page.locator('[data-runtime-dialog]').first();
  say(`E0 staged Remove ${target}: ${money(await dlgE.innerText().catch(() => '')).slice(0, 200)}`);
  const dis = fyRun(['runtime', 'disable', target, '--reason', 'walk: changed at the machine']);
  say(`E1 at the machine: fy runtime disable ${target} -> ${dis.code}: ${dis.out.slice(0, 200)}`);
  const sE = await snap(); const kE = await creds();
  await dlgE.locator(`button:has-text("Remove ${target}")`).first().click(); await stepUp(page, 'E2 window after the press');
  await wins().locator('[data-step-up-confirm]').click(); await page.waitForTimeout(9000);
  say(`E3 result: signs ${kE} -> ${await creds()}; window present ${await page.locator('[data-step-up-dialog]').count()}; sentences: ${await alertsOf(page)}; ${target} still there: ${rt().includes(target)}; FILES since the machine change: ${diff(sE, await snap())}`);
  // --limited device
  const minted = await world.adminCall('POST', '/v1/pair/code', { grants: 'limited' });
  const mb = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  const fp = new Map(new URL(mb.pairUrl ?? 'http://x/#').hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  const ctx2 = await world.phone({ hosted: true }); const p2 = ctx2.page; await p2.setViewportSize({ width: 390, height: 844 });
  await p2.goto(`${SITE}/pair`); await p2.evaluate(f => { window.location.hash = f; }, `v1;url=${encodeURIComponent(world.daemon.url)};code=${mb.code};fp=${fp}`); await pageSettled(p2);
  await p2.getByRole('button', { name: 'Connect' }).click();
  await p2.getByRole('button', { name: 'Skip for now' }).or(p2.locator('[data-first-passkey-offer]')).or(p2.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await p2.getByRole('button', { name: 'Skip for now' }).isVisible()) await p2.getByRole('button', { name: 'Skip for now' }).click();
  if (await p2.locator('[data-first-passkey-offer]').isVisible()) await p2.getByRole('button', { name: 'Not now' }).click();
  await p2.goto(`${base}/runtimes`); await p2.waitForTimeout(4500);
  const s3 = await snap();
  say(`H LIMITED DEVICE notice: ${await alertsOf(p2)}`);
  for (const sel of ['[data-runtime-actions]', '[data-runtime-rename]', '[data-runtime-remove]', '[data-disable-toggle]']) {
    const els = p2.locator(sel); const n = await els.count(); let dis = 0; for (let i = 0; i < n; i++) if (await els.nth(i).isDisabled().catch(() => false)) dis++;
    say(`H limited: ${sel}: ${n} found, ${dis} disabled`);
  }
  say(`H limited files: ${diff(s3, await snap())}`);
});

(process.env.H_ONLY ? test.skip : test)('4635 two removals one after the other', async () => {
  const base = `${SITE}/d/${encodeURIComponent(world.daemonId)}/settings`;
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  const names = ['cc-x', 'cc-c'].filter(n => rt().includes(n + ' Claude'));
  say(`I0 runtimes: ${rt().slice(0, 300)}; removing in turn: ${names.join(', ')}`);
  for (const n of names) {
    await page.goto(`${base}/runtimes`); await page.waitForTimeout(4500);
    await page.locator(`[data-runtime-actions="${n}"]`).first().click(); await page.waitForTimeout(700); await page.getByRole('menuitem', { name: /Remove/ }).first().click(); await page.waitForTimeout(3500);
    const k = await creds(); const s = await snap();
    await page.locator('[data-runtime-dialog]').first().locator('button:has-text("Remove")').last().click(); await page.waitForTimeout(2500);
    say(`I ${n}: window present ${await page.locator('[data-step-up-dialog]').count()}; `);
    await page.locator('[data-step-up-confirm]').first().click(); await page.waitForTimeout(7000);
    say(`I ${n}: signs ${k} -> ${await creds()}; gone: ${!rt().includes(n + ' Claude')}; sentences ${await alertsOf(page)}; FILES ${diff(s, await snap())}`);
  }
});
test.skip('4635 old two staged', async () => {
  const base = `${SITE}/d/${encodeURIComponent(world.daemonId)}/settings`;
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  say(`I0 runtimes: ${rt().slice(0, 400)}`);
  const names = [...rt().matchAll(/(?:^|\s)(ra1b|ra1|cc-x|cc-c|cc-b|rb1)(?: \(ra1\))? Claude/g)].map(m => m[1] as string);
  const [n1, n2] = [names.includes('cc-x') ? 'cc-x' : names[0], names.includes('cc-c') ? 'cc-c' : names[1]] as [string, string];
  say(`I the two runtimes: ${n1}, ${n2}`);
  const p2 = await page.context().newPage();
  const open = async (pg: Page, n: string): Promise<void> => { await pg.goto(`${base}/runtimes`); await pg.waitForTimeout(4500); await pg.locator(`[data-runtime-actions="${n}"]`).first().click(); await pg.waitForTimeout(700); await pg.getByRole('menuitem', { name: /Remove/ }).first().click(); await pg.waitForTimeout(3500); await pg.locator('[data-runtime-dialog]').first().locator('button:has-text("Remove")').last().click(); await pg.waitForTimeout(2500); };
  await open(page, n1); await open(p2, n2);
  say(`I two windows open: page1 ${await page.locator('[data-step-up-dialog]').count()}, page2 ${await p2.locator('[data-step-up-dialog]').count()}; FILES ${diff(await snap(), await snap())}`);
  const s0 = await snap(); const k0 = await creds(); const r0 = rt();
  await page.locator('[data-step-up-confirm]').first().click(); await page.waitForTimeout(7000);
  const k1 = await creds(); const s1 = await snap();
  say(`I1 confirmed the FIRST: signs ${k0} -> ${k1}; ${n1} gone: ${!rt().includes(n1 + ' Claude')}; ${n2} still there: ${rt().includes(n2 + ' Claude')}; FILES ${diff(s0, s1)}`);
  say(`I2 the SECOND window now: present ${await p2.locator('[data-step-up-dialog]').count()}; text: ${money(await p2.locator('[data-step-up-dialog]').first().innerText().catch(() => '(none)')).slice(0, 200)}`);
  await p2.locator('[data-step-up-confirm]').first().click().catch(() => undefined); await p2.waitForTimeout(7000);
  say(`I3 confirmed the SECOND: signs ${k1} -> ${await creds()} (asked again if it rose); ${n2} gone: ${!rt().includes(n2 + ' Claude')}; sentences: ${await alertsOf(p2)}; FILES ${diff(s1, await snap())}`);
});
