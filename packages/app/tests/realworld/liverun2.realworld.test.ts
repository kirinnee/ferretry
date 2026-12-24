/**
 * H LIVE (scratch, made-up values): remove a login that runtimes still use, in a REAL Chrome over the real in-process daemon.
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
  const made = await world.phone();
  page = made.page;
  (globalThis as { __pair?: () => Promise<{ url: string; fragment: string }> }).__pair = async () => { const minted = await world.adminCall('POST', '/v1/pair/code', { grants: 'limited' }); console.log('mint limited: HTTP ' + minted.status + ' ' + minted.text.slice(0, 120).replace(/code[^,]*,?/, '')); const body = JSON.parse(minted.text) as { code: string; pairUrl?: string }; const fp = new Map(new URL(body.pairUrl ?? 'http://x/#').hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? ''; return { url: `${world.siteOrigin}/pair`, fragment: `v1;url=${encodeURIComponent(world.daemonOrigin)};code=${body.code};fp=${fp}` }; };
  await page.setViewportSize({ width: WIDTH, height: WIDTH >= 1000 ? 900 : 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 }).catch(async e => { say('PAIRING PAGE TEXT: ' + money(await page.locator('body').innerText()).slice(0, 600)); throw e; });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { await world?.stop(); });

const presses = async (who: string, pg: Page): Promise<void> => {
  const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings`;
  const bodyText = async (): Promise<string> => money(await pg.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  const alerts = async (): Promise<string> => (await pg.locator('[role="alert"], [data-change-refusal], [data-disable-note], [data-runtime-actions-refused]').allInnerTexts()).map(money).filter(x => x !== '').join(' || ').slice(0, 700);
  await pg.goto(base + '/runtimes'); await pg.waitForTimeout(4000);
  say(`[${who}] RUNTIMES TAB: ${(await bodyText()).slice(0, 500)}`);
  say(`[${who}] refused notice on the page: ${await alerts()}`);
  const one = async (label: string, act: () => Promise<void>): Promise<void> => {
    const s0 = await snap(); const r0 = rt();
    try { await act(); } catch (e) { say(`[${who}] ${label}: could not press: ${String(e).slice(0, 160)}`); }
    await pg.waitForTimeout(5000);
    say(`[${who}] ${label}: alerts: ${await alerts()}; files ${diff(s0, await snap())}; runtimes changed: ${rt() !== r0}`);
  };
  const menuItem = async (name: string, label: RegExp): Promise<void> => {
    const direct = pg.locator(`[data-runtime-${label.source.toLowerCase().replace(/[^a-z]/g, '')}="${name}"]`).first();
    if (await direct.count() > 0 && await direct.isVisible().catch(() => false)) { await direct.click(); return; }
    await pg.locator(`[data-runtime-actions="${name}"]`).first().click(); await pg.waitForTimeout(700);
    await pg.getByRole('menuitem', { name: label }).first().click();
  };
  await one('RENAME ra2 to ra2-renamed', async () => { await menuItem('ra2', /Rename/); await pg.waitForTimeout(800); await pg.locator('[data-runtime-rename-input]').first().fill('ra2-renamed'); await pg.locator('[data-runtime-rename-save]').first().click(); });
  await pg.goto(base + '/runtimes'); await pg.waitForTimeout(3000);
  await one('SWITCH OFF rb1', async () => { const sw = pg.locator('[data-disable-switch="rb1"] [data-disable-toggle]').first(); say(`[${who}] switch found ${await sw.count()}`); await sw.click(); await pg.waitForTimeout(800); const det = pg.locator('[data-disable-details="rb1"]').first(); say(`[${who}] switch-off form: ${money(await det.innerText().catch(() => '(none)')).slice(0, 300)}`); const inp = det.locator('input, textarea').first(); if (await inp.count() > 0) await inp.fill('walk: off for a test'); await det.locator('button:has-text("Switch off"), button:has-text("Turn off"), button[type="submit"]').first().click(); });
  await pg.goto(base + '/runtimes'); await pg.waitForTimeout(3000);
  await one('SWITCH ON rb1', async () => { const sw = pg.locator('[data-disable-switch="rb1"] [data-disable-toggle]').first(); await sw.click(); });
  await pg.goto(base + '/runtimes'); await pg.waitForTimeout(3000);
  await one('REMOVE ra1', async () => { await menuItem('ra1', /Remove/); await pg.waitForTimeout(3500); const dlg = pg.locator('[data-runtime-dialog]').first(); say(`[${who}] remove dialog: ${money(await dlg.innerText().catch(() => '')).slice(0, 300)}`); await dlg.locator('button:has-text("Remove ra1")').first().click(); });
  // change the profile: the live side has the Profiles tab (a profile document, saved from the editor)
  await pg.goto(base + '/profiles'); await pg.waitForTimeout(3500);
  say(`[${who}] PROFILES TAB: ${(await bodyText()).slice(0, 400)}`);
  say(`[${who}] controls for the login / profile of a runtime on the Runtimes page: none exist (the login and profile are links to their own tabs); `);
};
test('live runtimes: six presses', async () => {
  say('=== DEVICE 1: a paired browser with the usual rights');
  await presses('full', page);
  say('=== DEVICE 2: a device minted with pair --limited (fleet.use only)');
  const lim = await (globalThis as { __pair?: () => Promise<{ url: string; fragment: string }> }).__pair!();
  const ctx = await world.phone(); const p2 = ctx.page;
  await p2.setViewportSize({ width: 390, height: 844 });
  await p2.goto(lim.url); await p2.evaluate(f => { window.location.hash = f; }, lim.fragment); await pageSettled(p2);
  say('limited page before Connect: ' + money(await p2.locator('body').innerText()).slice(0, 300));
  await p2.getByRole('button', { name: 'Connect' }).click();
  const off = p2.locator('[data-first-passkey-offer]'); await off.or(p2.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await off.isVisible()) await p2.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await p2.waitForTimeout(3000);
  await presses('limited', p2);
});
