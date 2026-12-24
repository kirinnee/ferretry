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

test('live runtimes walk', async () => {
  const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings`;
  const body = async (): Promise<string> => money(await page.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  await page.goto(base + '/runtimes');
  await page.waitForTimeout(4000);
  say(`RUNTIMES TAB (${WIDTH}px): ${(await body()).slice(0, 1200)}`);
  const s0 = await snap(); const rt0 = rt();
  say(`data attrs: remove buttons ${await page.locator('[data-runtime-remove]').count()}, action menus ${await page.locator('[data-runtime-actions]').count()}, rows ${await page.locator('[data-runtime-row]').count()}`);
  // open the page of ra1 and list what can be changed there
  const link = page.getByText('ra1', { exact: true }).first();
  if (await link.count() > 0) await link.click().catch(() => undefined);
  await page.waitForTimeout(2500);
  const rp = page.locator('[data-runtime-page="ra1"]');
  say(`RUNTIME PAGE ra1 present: ${await rp.count()}; text: ${money(await rp.first().innerText().catch(() => '')).slice(0, 1200)}`);
  say(`controls on the page: buttons [${(await rp.locator('button').allInnerTexts()).map(money).join(' | ')}] links [${(await rp.locator('a').allInnerTexts()).map(money).join(' | ')}] selects ${await rp.locator('[data-select-box]').count()}`);
  // Remove ra1 (it is the LIVE side's own remove dialog)
  let rm = page.locator('[data-runtime-remove="ra1"]').first();
  if (await rm.count() === 0) { const menu = page.locator('[data-runtime-actions="ra1"]').first(); if (await menu.count() > 0) { await menu.click().catch(() => undefined); await page.waitForTimeout(800); } rm = page.getByRole('menuitem', { name: /Remove/ }).first(); }
  say(`remove control found: ${await rm.count()}`);
  if (await rm.count() === 0) { say(`PAGE: ${(await body()).slice(0, 1500)}`); return; }
  await rm.click(); await page.waitForTimeout(4000);
  const dlg = page.locator('[data-runtime-dialog]').first();
  say(`REMOVE DIALOG: ${money(await dlg.innerText().catch(() => '')).slice(0, 1500)}`);
  say(`FILES after opening the dialog: ${diff(s0, await snap())}`);
  const submit = dlg.locator('button.kt-btn[data-variant="danger"], button:has-text("Remove")').last();
  say(`confirm button: ${money(await submit.innerText().catch(() => '(none)'))}`);
  await submit.click(); 
  for (let i = 0; i < 20 && rt() === rt0; i++) await page.waitForTimeout(1500);
  say(`AFTER PRESS alerts: ${(await page.locator('[role="alert"]').allInnerTexts()).map(money).join(' || ').slice(0, 900)}; dialogs: ${(await page.locator('[role="dialog"]').allInnerTexts()).map(money).join(' | ').slice(0, 500)}`);
  say(`FILES after press (governed device): ${diff(s0, await snap())}; runtimes same: ${rt() === rt0}`);
  const pend = await world.adminCall('GET', '/v1/config/pending').catch(() => ({ status: 0, text: '' }));
  say(`PENDING for the owner: HTTP ${pend.status}`);
});
