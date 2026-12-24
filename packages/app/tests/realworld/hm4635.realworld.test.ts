/**
 * H 4635 (scratch, made-up values): remove a login that runtimes still use, in a REAL Chrome over the real in-process daemon.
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

test('4635 walk', async () => {
  const url = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/logins`;
  const body = async (): Promise<string> => money(await page.locator('body').innerText());
  const rt = (): string => fyRun(['runtime', 'ls']).out;
  await page.goto(url);
  await page.waitForTimeout(4000);
  say(`LOGINS PAGE (${WIDTH}px): ${(await body()).slice(0, 900)}`);
  // open the login cc-a
  const row = page.locator('[data-login-row], [data-login]').filter({ hasText: 'cc-a' }).first();
  say(`login rows by data attr: ${await page.locator('[data-login-row], [data-login]').count()}`);
  if (await row.count() > 0) await row.click().catch(() => undefined); else await page.getByText('cc-a', { exact: false }).first().click().catch(() => undefined);
  await page.waitForTimeout(1500);
  const ask = page.locator('[data-login-remove-ask]').first();
  say(`remove button present: ${await ask.count()}; text: ${await ask.count() > 0 ? money(await ask.innerText()) : '-'}`);
  if (await ask.count() === 0) { say(`AFTER OPEN: ${(await body()).slice(0, 1500)}`); return; }
  const s0 = await snap();
  const rt0 = rt();
  say(`RUNTIMES BEFORE: ${rt0.slice(0, 900)}`);
  await ask.click();
  await page.waitForTimeout(2500);
  const panel = page.locator('[data-login-remove-in-use]').first();
  say(`PANEL OPENED: ${await panel.count()}; text: ${money(await panel.innerText().catch(() => '')).slice(0, 1400)}`);
  say(`PICKERS: ${await page.locator('[data-login-remove-runtime]').count()}; each shows: ${(await page.locator('[data-login-remove-runtime]').allInnerTexts()).map(money).join(' || ').slice(0, 700)}`);
  const check = page.locator('[data-login-remove-check]').first();
  say(`CHECK BUTTON untouched: disabled=${await check.isDisabled()}`);
  await check.click({ force: true, timeout: 5000 }).catch(e => say('forced press: ' + String(e).slice(0, 100)));
  await page.waitForTimeout(2500);
  say(`AFTER FORCED PRESS (nothing chosen): ${money(await panel.innerText().catch(() => '')).slice(0, 600)}; files: ${diff(s0, await snap())}`);
  say(`PICKER HTML: ${(await page.locator('[data-login-remove-runtime]').first().innerHTML()).slice(0, 900)}`);
  // Keep it = Cancel
  await page.locator('[data-login-remove-keep]').first().click();
  await page.waitForTimeout(1500);
  say(`AFTER KEEP IT (Cancel): files: ${diff(s0, await snap())}; runtimes same: ${rt() === rt0}`);

  // ---- choose: ra1 -> another login, ra2 and the made one removed with the login
  const pick = async (name: string, label: RegExp): Promise<string> => {
    const trig = page.locator(`[data-login-remove-runtime="${name}"] [data-select-box]`).first();
    await trig.click(); await page.waitForTimeout(500);
    const opts = page.locator('[role="option"]');
    const texts = (await opts.allInnerTexts()).map(money);
    await opts.filter({ hasText: label }).first().click(); await page.waitForTimeout(500);
    return texts.join(' | ');
  };
  await page.locator('[data-login-remove-ask]').first().click(); await page.waitForTimeout(2000);
  say(`OPTIONS for ra1: ${await pick('ra1', /Move to/)}`);
  await pick('ra2', /Remove it/);
  await pick('cc-a', /Remove it/);
  say(`AFTER CHOOSING: ${money(await page.locator('[data-login-remove-in-use]').first().innerText()).slice(0, 700)}`);
  const check2 = page.locator('[data-login-remove-check]').first();
  say(`CHECK disabled with every runtime chosen but the NEW DEFAULT untouched: ${await check2.isDisabled()}`);
  { const trig = page.locator('[data-login-remove-default] [data-select-box]').first(); await trig.click(); await page.waitForTimeout(500);
    const opts = page.locator('[role="option"]'); const texts = (await opts.allInnerTexts()).map(money);
    say(`DEFAULT picker options: ${texts.join(' | ')}`);
    await opts.filter({ hasNotText: /^Choose/ }).first().click(); await page.waitForTimeout(800); }
  say(`CHECK disabled after the default is chosen: ${await check2.isDisabled()}`);
  await check2.click(); await page.waitForTimeout(4000);
  const staged = money(await page.locator('[data-login-remove-in-use]').first().innerText());
  say(`STAGED PAGE: ${staged.slice(0, 1800)}`);
  say(`the staged page says "model": ${/model/i.test(staged)}; names the ferrets: ${/ferret/i.test(staged)}`);
  say(`FILES after staging (Cancel = never pressing the red button): ${diff(s0, await snap())}; runtimes same: ${rt() === rt0}`);
  // Change choices = back, nothing changed
  const back = page.getByRole('button', { name: 'Change choices' });
  if (await back.count() > 0) { await back.click(); await page.waitForTimeout(1500); say(`AFTER Change choices: files ${diff(s0, await snap())}`); await page.locator('[data-login-remove-check]').first().click(); await page.waitForTimeout(3000); }
  say(`RED BUTTON text: ${money(await page.locator('button:has-text("Remove login")').first().innerText().catch(() => '(none)'))}; disabled: ${await page.locator('button:has-text("Remove login")').first().isDisabled().catch(() => 'n/a')}`);
  await page.screenshot({ path: join(tmpdir(), 'h4635-staged.png') }).catch(() => undefined);
  // Press the red button
  const s1 = await snap();
  const red = page.locator('button:has-text("Remove login")');
  say(`red buttons matching: ${await red.count()}: ${(await red.allInnerTexts()).map(money).join(' | ')}`);
  say(`PANEL BEFORE PRESS: ${money(await page.locator('[data-login-remove]').first().innerText().catch(() => '(none)')).slice(0, 500)}; apply panel: ${money(await page.locator('[data-change-apply], [data-apply-panel]').first().innerText().catch(() => '(none)')).slice(0, 400)}`);
  await red.first().click();
  for (let i = 0; i < 20 && rt() === rt0; i++) await page.waitForTimeout(1500);
  say(`AFTER PRESS (alerts): ${(await page.locator('[role="alert"]').allInnerTexts()).map(money).join(' || ').slice(0, 800)}; refusal: ${(await page.locator('[data-change-refusal]').allInnerTexts()).map(money).join(' | ').slice(0, 400)}; dialogs: ${(await page.locator('[role="dialog"]').allInnerTexts()).map(money).join(' | ').slice(0, 500)}`);
  say(`LAST PAGE after Remove: ${(await body()).slice(0, 1200)}`);
  { const b = await body(); const hits = [...b.matchAll(/.{0,70}model.{0,70}/gi)].map(m => m[0]).slice(0, 4); say(`the last page says "model": ${hits.length > 0}; context: ${JSON.stringify(hits)}`); }
  say(`FILES after Remove (a paired browser = a governed device): ${diff(s1, await snap())}`);
  const pend = await world.adminCall('GET', '/v1/config/pending').catch(() => ({ status: 0, text: '' }));
  say(`PENDING for the owner: HTTP ${pend.status} ${money(pend.text).slice(0, 700)}`);
  const conf = await world.adminCall('POST', '/v1/config/confirm', {});
  say(`OWNER CONFIRMS at the machine: HTTP ${conf.status} ${money(conf.text).slice(0, 500)}`);
  await page.waitForTimeout(5000);
  say(`FILES after the owner's confirm: ${diff(s1, await snap())}`);
  say(`RUNTIMES AFTER: ${rt().slice(0, 900)}`);
  say(`LOGINS AFTER: ${fyRun(['login', 'ls']).out.slice(0, 500)}`);
});
