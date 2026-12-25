/**
 * IDLE CHAT COUNT (throwaway, never merged; brief 9): what does ONE open, idle chat ask of the daemon, per minute, per route?
 * A real daemon in the test process with the route meter, one talking ferret whose pane holds a long history, a real Chromium
 * paired over the clean link. Per scenario: open the chat, 30 s of settling, then 3 one-minute windows. Env: IDLE_ONLY (comma list
 * of scenario names), IDLE_OUT (result folder), IDLE_TAG (label of the build/variant).
 */
import { test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { sharedChromium } from '../../support/browser/index.ts';
import { openChat, sleep } from './chat.ts';
import { scrubbed, screenText } from './phone.ts';
import { TALK_FERRET } from './talk.ts';
import { startWorld, type World } from './world.ts';

process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
process.env.FY_RELAY_DIRECTORY_ORIGIN = 'off';
const OUT = process.env.IDLE_OUT ?? '/home/kirin/runs/idle-chat-out';
const TAG = process.env.IDLE_TAG ?? 'live';
const ONLY = (process.env.IDLE_ONLY ?? '390,1280-never,1280-files,1280-closed').split(',');
const HISTORY_LINES = Number(process.env.IDLE_HISTORY ?? 2500);
mkdirSync(OUT, { recursive: true });
const say = (line: string): void => {
  console.log(line);
  appendFileSync(join(OUT, 'log.txt'), `${new Date().toISOString()} ${line}\n`);
};

/** Pairs a fresh context over the clean link (phone-shaped for 390, desktop-shaped for 1280); says what the page showed on a failure. */
const pairWith = async (world: World, wide: boolean): Promise<{ context: BrowserContext; page: Page }> => {
  const target = await world.pairTarget();
  const { context, page } = wide
    ? await (async () => {
        const browser = await sharedChromium();
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
        return { context, page: await context.newPage() };
      })()
    : await world.phone();
  const seen: string[] = [];
  page.on('console', m => { if (seen.length < 12) seen.push(`console ${m.type()}: ${scrubbed(m.text(), [target.fragment, target.code]).slice(0, 160)}`); });
  page.on('requestfailed', r => { if (seen.length < 12) seen.push(`failed ${r.url().replace(/code=[^&;]*/g, 'code=x').slice(0, 100)} ${r.failure()?.errorText}`); });
  page.on('response', r => { if (r.status() >= 400 && seen.length < 12) seen.push(`http ${r.status()} ${r.url().slice(0, 100)}`); });
  try {
    await page.goto(target.url);
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await page.waitForTimeout(2_000); // geary's way: let the page settle once the code is in the address
    await page.getByRole('button', { name: 'Connect' }).click({ timeout: 30_000 });
    await page
      .waitForFunction(() => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer], [data-paired-toast]') !== null, null, { timeout: 10_000 })
      .catch(async () => {
        const again = page.getByRole('button', { name: 'Connect' });
        if (page.url().includes('/pair') && (await again.isVisible().catch(() => false))) {
          say('pressed Connect a second time');
          await again.click().catch(() => undefined);
        }
      });
    const offer = page.locator('[data-first-passkey-offer]');
    await Promise.any([offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 }), page.waitForURL(u => !u.pathname.startsWith('/pair'), { timeout: 60_000 })]);
    if (await offer.isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await Promise.any([page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 }), page.waitForURL(u => !u.pathname.startsWith('/pair'), { timeout: 60_000 })]);
    await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 3000 }).catch(() => undefined);
    await page
      .waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 120_000, polling: 500 })
      .catch(() => undefined);
    return { context, page };
  } catch (error) {
    const shown = scrubbed(await screenText(page, 400), [target.fragment, target.code]);
    say(`pairing failed: ${scrubbed(error, [target.fragment, target.code]).split('\n')[0]} | page shows: ${shown}`);
    say(`page events: ${JSON.stringify(seen)}`);
    throw new Error('pairing failed');
  }
};

/** Fills the talking ferret's pane with a long, ordinary-width history (typed into the pane through tmux's own paste). */
const fillPane = async (world: World): Promise<{ lines: number }> => {
  const tmux = Bun.which('tmux') ?? 'tmux';
  const sock = join(world.daemon.home, 'state', 'terminals', 'tmux.sock');
  const panes = Bun.spawnSync([tmux, '-S', sock, 'list-panes', '-a', '-F', '#{pane_id} #{pane_tty}']).stdout.toString().trim().split('\n');
  say(`panes: ${JSON.stringify(panes)}`);
  const [paneId, tty] = (panes[0] ?? '').split(' ');
  const file = join(OUT, 'history.txt');
  writeFileSync(file, `${Array.from({ length: HISTORY_LINES }, (_, i) => `line ${i + 1}: ordinary text of about eighty characters, kept the same width on every line ${i % 97}`).join('\n')}\n`);
  // Written to the pane's own terminal device: it lands in the pane's history as the program's output, with no typed input.
  const pasted = Bun.spawnSync(['sh', '-c', `cat '${file}' > '${tty}'`]);
  const target = paneId ?? '';
  await sleep(8000);
  const captured = Bun.spawnSync([tmux, '-S', sock, 'capture-pane', '-p', '-S', '-', '-E', '-', '-t', target]);
  const lines = captured.stdout.toString().split('\n').length;
  say(`pane history: pasted ${HISTORY_LINES} lines (paste exit ${pasted.exitCode}); capture-pane -S - holds ${lines} lines, ${captured.stdout.length} bytes`);
  return { lines };
};

interface Minute {
  readonly routes: Record<string, { count: number; bytes: number }>;
  readonly wireDaemonDown: number;
  readonly wireDaemonUp: number;
  readonly wireSiteDown: number;
}

const windowOf = (world: World): Minute => {
  const routes: Record<string, { count: number; bytes: number }> = {};
  for (const entry of world.routeEntries()) {
    const cell = (routes[entry.route] ??= { count: 0, bytes: 0 });
    cell.count += 1;
    cell.bytes += entry.bytes;
  }
  const c = world.counters();
  return { routes, wireDaemonDown: c.daemon.down, wireDaemonUp: c.daemon.up, wireSiteDown: c.site.down };
};

const subtract = (now: Minute, before: Minute): Minute => {
  const routes: Record<string, { count: number; bytes: number }> = {};
  for (const [route, cell] of Object.entries(now.routes)) {
    const old = before.routes[route] ?? { count: 0, bytes: 0 };
    if (cell.count - old.count > 0) routes[route] = { count: cell.count - old.count, bytes: cell.bytes - old.bytes };
  }
  return {
    routes,
    wireDaemonDown: now.wireDaemonDown - before.wireDaemonDown,
    wireDaemonUp: now.wireDaemonUp - before.wireDaemonUp,
    wireSiteDown: now.wireSiteDown - before.wireSiteDown,
  };
};

test(
  'idle chat count',
  async () => {
    const world = await startWorld({ seed: 31, talk: true, board: false });
    const result: Record<string, unknown> = { tag: TAG };
    try {
      // No padTail: a daemon inside the test starts no tails, so no new chat row is ever served; the chat is opened as it is.
      const padded = { marker: '', tailBytes: 0 };
      const pane = await fillPane(world);
      result.paneLines = pane.lines;
      result.chatTailBytes = padded.tailBytes;
      for (const name of ONLY) {
        say(`scenario ${name}: pairing`);
        const { context, page: first } = await pairWith(world, name !== '390');
        await first.close().catch(() => undefined); // the page paired on (agenda) must not ask anything beside the chat
        const opened = await openChat(world, context, padded.marker, 120_000, false);
        const page = opened.page;
        await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }).catch(() => say('composer not seen'));
        say(`scenario ${name}: chat open (${Math.round(opened.ms)} ms)`);
        const toggle = page.locator('[data-side-toggle]').first();
        if (name === '1280-files' || name === '1280-closed') {
          await toggle.click();
          await sleep(2000);
          const tabs = await page.locator('[role=tab]').allInnerTexts().catch(() => []);
          const aria = await page.locator('[data-ferret-side] [role=tab], [data-ferret-side] [data-phone-chip]').evaluateAll(els => els.map(e => `${(e as HTMLElement).innerText}|${e.getAttribute('aria-selected')}`)).catch(() => []);
          say(`tabs after opening the column: ${JSON.stringify(tabs)} side: ${JSON.stringify(aria)}`);
          const files = page.locator('[data-ferret-side] [role=tab], [data-ferret-side] [data-phone-chip]').filter({ hasText: /Files/ }).first();
          await files.click({ timeout: 15_000 }).then(() => say('Files tab clicked'), () => say('no Files tab found'));
          if (name === '1280-closed') {
            await sleep(3000);
            await toggle.click();
          }
        }
        if (name === '1280-cycle') {
          // Friday row: the Console SHOWN on the build: does it read at once and every 3 s, and stop when hidden again?
          await sleep(30_000);
          const stamps: Record<string, { atMs: number; snapshotsAfterMs: number[]; count: number }> = {};
          const phase = async (label: string, act: () => Promise<void>): Promise<void> => {
            world.resetCounters();
            const t0 = Date.now();
            await act();
            const acted = Date.now();
            await sleep(30_000);
            const snaps = world.routeEntries().filter(e => e.route.endsWith('/snapshot'));
            stamps[label] = { atMs: acted - t0, snapshotsAfterMs: snaps.map(e => e.startedAt - acted).slice(0, 12), count: snaps.length };
            say(`cycle ${label}: ${JSON.stringify(stamps[label])}`);
          };
          await phase('closed (before)', async () => undefined);
          await phase('column opened, Console shown', async () => { await toggle.click(); });
          await phase('Chat tab shown (Console hidden behind it)', async () => { await page.locator('[data-ferret-side] [role=tab]').filter({ hasText: /^Chat/ }).first().click({ timeout: 15_000 }).catch(() => say('no Chat tab')); });
          await phase('Console tab shown again', async () => { await page.locator('[data-ferret-side] [role=tab]').filter({ hasText: /Console/ }).first().click({ timeout: 15_000 }).catch(() => say('no Console tab')); });
          await phase('column closed again', async () => { await toggle.click(); });
          result[name] = stamps;
          writeFileSync(join(OUT, `result-${TAG}.json`), JSON.stringify(result, null, 1));
          await context.close().catch(() => undefined);
          continue;
        }
        await sleep(30_000); // settling
        world.resetCounters();
        const minutes: Minute[] = [];
        let before = windowOf(world);
        for (let m = 1; m <= 3; m += 1) {
          await sleep(60_000);
          const now = windowOf(world);
          minutes.push(subtract(now, before));
          before = now;
        }
        result[name] = minutes;
        writeFileSync(join(OUT, `result-${TAG}.json`), JSON.stringify(result, null, 1));
        say(`scenario ${name}: ${JSON.stringify(minutes.map(x => ({ routes: x.routes, down: x.wireDaemonDown, up: x.wireDaemonUp })))}`);
        await context.close().catch(() => undefined);
      }
    } finally {
      writeFileSync(join(OUT, `result-${TAG}.json`), JSON.stringify(result, null, 1));
      await world.stop();
    }
  },
  3_000_000,
);
