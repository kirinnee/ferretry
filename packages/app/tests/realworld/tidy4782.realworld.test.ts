/**
 * Tidy (PR 4782) walk, scratch, made-up files: Settings > Tidy "Clear now" with REAL files, in a real Chrome over the in-process daemon of the PR's tree.
 * Every file by sha256 before and after each step; Keep, Escape, Delete, a list that changes while the ask is open, a link and a git folder stay, Delete then Keep as fast as possible.
 */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { rm, lstat, mkdir, readdir, readFile, readlink, symlink, utimes, lutimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
let world: World;
let page: Page;
let wroot = '';
const say = (line: string): void => console.log(line);
const money = (s: string): string => s.replace(/\s+/g, ' ').trim();
const AGO = new Date(Date.now() - 3 * 86_400_000);
const IDS = ['mwtd0001-aaaa0001', 'mwtd0002-aaaa0002', 'mwtd0003-aaaa0003'];

const age = async (p: string): Promise<void> => { const st = await lstat(p); if (st.isSymbolicLink()) await lutimes(p, AGO, AGO); else await utimes(p, AGO, AGO); };
const ageTree = async (dir: string): Promise<void> => { for (const n of await readdir(dir)) { const p = join(dir, n); const st = await lstat(p); if (st.isDirectory()) await ageTree(p); await age(p); } await age(dir); };
const record = async (home: string, id: string, name: string, folder: string): Promise<void> => {
  const d = join(home, 'state', 'ferrets', id);
  await mkdir(d, { recursive: true, mode: 0o700 });
  await writeFile(join(d, 'ferret.json'), JSON.stringify({ format: 1, id, name, role: 'lead', harness: 'claude-code', runner: 'tmux', runtime: 'claude-default', folder, state: 'stopped', createdAt: AGO.toISOString(), stateAt: AGO.toISOString() }) + '\n', { mode: 0o600 });
};
/** the throwaway files of two stopped ferrets, a git folder's, and a link */
const fill = async (root: string): Promise<void> => {
  const a = join(root, IDS[0] as string); const b = join(root, IDS[1] as string); const c = join(root, IDS[2] as string);
  for (const d of [a, b, c]) await mkdir(d, { recursive: true });
  await writeFile(join(a, 'build.log'), Buffer.from(crypto.getRandomValues(new Uint8Array(65536))).toString('hex').repeat(60));
  await mkdir(join(a, 'node_modules', 'left-pad'), { recursive: true });
  for (let i = 0; i < 6; i++) await writeFile(join(a, 'node_modules', 'left-pad', `f${i}.js`), `made-up ${i}\n`.repeat(50));
  for (let i = 0; i < 8; i++) await writeFile(join(a, `note-${i}.txt`), `made-up note ${i}\n`);
  await rm(join(a, 'shared'), { force: true }); await symlink('/tmp', join(a, 'shared'));
  await writeFile(join(b, 'report.md'), 'made-up report line\n'.repeat(1000));
  await mkdir(join(c, '.git'), { recursive: true }); await writeFile(join(c, '.git', 'HEAD'), 'ref: refs/heads/main\n'); await writeFile(join(c, 'work.txt'), 'unpushed made-up work\n');
  for (const d of [a, b, c]) await ageTree(d);
};
/** sha256 of every file and the target of every link, by path under the root */
const hashAll = async (root: string): Promise<Map<string, string>> => {
  const m = new Map<string, string>();
  const rec = async (dir: string): Promise<void> => { let names: string[] = []; try { names = await readdir(dir); } catch { return; } for (const n of names) { const p = join(dir, n); const st = await lstat(p); const rel = p.slice(root.length); if (st.isSymbolicLink()) m.set(rel, 'link->' + await readlink(p)); else if (st.isDirectory()) { m.set(rel + '/', 'dir'); await rec(p); } else m.set(rel, createHash('sha256').update(await readFile(p)).digest('hex').slice(0, 10)); } };
  await rec(root); return m;
};
const diff = (a: Map<string, string>, b: Map<string, string>): string => {
  const ch = [...b].filter(([k, v]) => a.has(k) && a.get(k) !== v).map(([k]) => k);
  const ad = [...b.keys()].filter(k => !a.has(k)); const rm = [...a.keys()].filter(k => !b.has(k));
  return `changed ${ch.length}, added ${ad.length} [${ad.slice(0, 4).join(', ')}], removed ${rm.length} [${rm.slice(0, 6).join(', ')}${rm.length > 6 ? ', …' : ''}]`;
};

beforeAll(async () => {
  world = await startWorld({ daemonBinary: process.env.H_CBIN ? process.env.H_CBIN + '/fyd' : undefined,
    seed: 4782, board: false,
    extraSeed: async (home: string) => {
      wroot = `${home}-worktrees`;
      await mkdir(wroot, { recursive: true });
      await fill(wroot);
      await record(home, IDS[0] as string, 'Tess', join(wroot, IDS[0] as string));
      await record(home, IDS[1] as string, 'Uma', join(wroot, IDS[1] as string));
      await record(home, IDS[2] as string, 'Vic', join(wroot, IDS[2] as string));
    },
  } as never);
  const target = await world.pairTarget();
  const made = await world.phone(); page = made.page;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.getByRole('button', { name: 'Skip for now' }).or(offer).or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible()) await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.waitForTimeout(1500);
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { await world?.stop(); });

test('tidy walk', async () => {
  const body = async (): Promise<string> => money(await page.locator('body').innerText());
  const url = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/tidy`;
  const openAsk = async (): Promise<void> => { await page.locator('[data-variant="primary"]:has-text("Clear now")').first().click(); await page.locator('[data-tidy-ask]').first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(600); };
  const askText = async (): Promise<string> => money(await page.locator('[data-tidy-ask]').first().innerText().catch(() => '(no ask)'));
  const gone = async (): Promise<boolean> => (await page.locator('[data-tidy-ask]').count()) === 0;
  const hash0 = await hashAll(wroot);
  say(`root ${wroot.split('/').pop()}; files ${hash0.size}`);
  await page.goto(url); await page.waitForTimeout(4000);
  say(`TIDY PAGE (390): ${(await body()).slice(0, 900)}`);
  say(`total line: ${money(await page.locator('[data-tidy-total]').first().innerText().catch(() => '(none)'))}`);
  // step 3
  await openAsk();
  say(`ASK: ${(await askText()).slice(0, 1600)}`);
  say(`ferret rows in the ask: ${await page.locator('[data-tidy-ask-ferret]').count()}; Keep focused: ${await page.evaluate(() => document.activeElement?.hasAttribute('data-tidy-keep') ?? false)}; first button in the dialog is Keep: ${await page.locator('[data-tidy-keep]').count() > 0}`);
  say(`DISK after opening the ask: ${diff(hash0, await hashAll(wroot))}`);
  // step 4: Keep, then Escape
  await page.locator('[data-tidy-keep]').first().click(); await page.waitForTimeout(1200);
  say(`after KEEP: ask closed ${await gone()}; disk ${diff(hash0, await hashAll(wroot))}; page: ${(await body()).slice(0, 300)}`);
  await openAsk(); await page.keyboard.press('Escape'); await page.waitForTimeout(1200);
  say(`after ESCAPE: ask closed ${await gone()}; disk ${diff(hash0, await hashAll(wroot))}`);
  // step 5: the list changes while the ask is open
  await openAsk();
  const extra = join(wroot, IDS[0] as string, 'extra.txt'); await writeFile(extra, 'x\n'); await age(extra);
  await page.locator('[data-tidy-delete]').first().click(); await page.waitForTimeout(4000);
  const afterChange = await hashAll(wroot);
  say(`DELETE with a changed list: page: ${(await body()).slice(0, 700)}`);
  say(`ask text now: ${(await askText()).slice(0, 700)}`);
  say(`disk: ${diff(hash0, afterChange)} (only extra.txt may be new; nothing removed: ${[...hash0.keys()].every(k => afterChange.has(k))})`);
  // step 6: Delete for real (the ask was closed by the refusal: open it again, as the steps say)
  say('ask closed after the refusal: ' + (await gone()));
  if (await gone()) await openAsk();
  say('ASK again: ' + (await askText()).slice(0, 700));
  await page.locator('[data-tidy-delete]').first().click(); await page.waitForTimeout(6000);
  const left = await hashAll(wroot);
  say(`DELETE for real: page: ${(await body()).replace(/^.*Online Tidy /, 'Tidy ').slice(0, 900)}`);
  say(`left: ${[...left].map(([k, v]) => `${k}=${v}`).join(' ; ').slice(0, 900)}`);
  say(`link intact: ${(left.get(`/${IDS[0]}/shared`) ?? 'GONE')}; /tmp itself still there: ${(await lstat('/tmp').then(() => true, () => false))}; git folder intact: ${left.get(`/${IDS[2]}/.git/HEAD`) === hash0.get(`/${IDS[2]}/.git/HEAD`) && left.get(`/${IDS[2]}/work.txt`) === hash0.get(`/${IDS[2]}/work.txt`)}`);
  // step 7: the race, three ways, on fresh files
  for (const how of ['delete-then-escape', 'delete-then-keep', 'keep-then-delete', 'keep-then-delete', 'delete-then-keep'] as const) {
    await fill(wroot).catch(() => undefined);
    for (const id of IDS.slice(0, 2)) await record(world.daemon.home, id, id === IDS[0] ? 'Tess' : 'Uma', join(wroot, id));
    await page.goto(url); await page.waitForTimeout(3500);
    const h = await hashAll(wroot);
    await openAsk();
    const kb = await page.locator('[data-tidy-keep]').first().boundingBox(); const db = await page.locator('[data-tidy-delete]').first().boundingBox();
    const pt = (bx: { x: number; y: number; width: number; height: number } | null) => ({ x: (bx?.x ?? 0) + (bx?.width ?? 0) / 2, y: (bx?.y ?? 0) + (bx?.height ?? 0) / 2 });
    const K = pt(kb); const D = pt(db);
    if (how === 'delete-then-escape') await Promise.all([page.mouse.click(D.x, D.y), page.keyboard.press('Escape')]);
    if (how === 'delete-then-keep') await Promise.all([page.mouse.click(D.x, D.y), page.mouse.click(K.x, K.y)]);
    if (how === 'keep-then-delete') await Promise.all([page.mouse.click(K.x, K.y), page.mouse.click(D.x, D.y)]);
    await page.waitForTimeout(700);
    say(`[${how}] 0.7 s later: ask open ${!(await gone())}; button text: ${money(await page.locator('[data-tidy-delete]').first().innerText().catch(() => '(gone)'))}`);
    await page.waitForTimeout(6000);
    const after = await hashAll(wroot);
    say(`[${how}] final: ${diff(h, after)}; page: ${(await body()).replace(/^.*Online Tidy /, 'Tidy ').slice(0, 500)}`);
  }
  // 1280 once
  await page.setViewportSize({ width: 1280, height: 900 });
  await fill(wroot).catch(() => undefined);
  for (const id of IDS.slice(0, 2)) await record(world.daemon.home, id, id === IDS[0] ? 'Tess' : 'Uma', join(wroot, id));
  await page.goto(url); await page.waitForTimeout(3500);
  const h1280 = await hashAll(wroot);
  await openAsk();
  say(`1280: ask: ${(await askText()).slice(0, 500)}`);
  const box = await page.locator('[data-tidy-ask]').first().boundingBox();
  say(`1280: ask box ${JSON.stringify(box)}; Keep focused: ${await page.evaluate(() => document.activeElement?.hasAttribute('data-tidy-keep') ?? false)}`);
  await page.locator('[data-tidy-keep]').first().click(); await page.waitForTimeout(1000);
  say(`1280 after Keep: disk ${diff(h1280, await hashAll(wroot))}`);
  await openAsk(); await page.locator('[data-tidy-delete]').first().click(); await page.waitForTimeout(6000);
  say(`1280 after Delete: page ${(await body()).replace(/^.*Online Tidy /, 'Tidy ').slice(0, 500)}; disk ${diff(h1280, await hashAll(wroot))}`);
});
