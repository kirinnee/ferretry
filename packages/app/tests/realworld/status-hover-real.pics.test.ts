/** Throwaway: the REAL Status page over a real daemon with made-up logins, pictures at 390 and 1280. */
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
let world: World;
let page: Page;
const dir = process.env.FY_PICS_DIR ?? '/tmp/streal';

beforeAll(async () => {
  world = await startWorld({ seed: 12, talk: true, board: false });
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page
    .waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 })
    .catch(async () => {
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click();
      await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
    });
});
afterAll(async () => {
  await world?.stop();
});

const add = async (id: string, harness: string, store: string) => {
  const staged = await world.adminCall('POST', '/v1/logins/changes', { kind: 'login.add', id, harness, store });
  console.log(
    `ADD ${id} ${harness} ${store} -> ${staged.status} ${staged.status === 200 ? '' : staged.text.slice(0, 200)}`,
  );
  if (staged.status !== 200) return false;
  const changeId = (JSON.parse(staged.text) as { id: string }).id;
  const applied = await world.adminCall('POST', `/v1/logins/changes/${changeId}/apply`, {});
  console.log(`APPLY ${id} -> ${applied.status} ${applied.status === 200 ? '' : applied.text.slice(0, 200)}`);
  return applied.status === 200;
};

const tree = (dirPath: string, depth = 0): string[] => {
  if (depth > 4) return [];
  try {
    return readdirSync(dirPath).flatMap(name => {
      const path = join(dirPath, name);
      return statSync(path).isDirectory() ? [`${path}/`, ...tree(path, depth + 1)] : [path];
    });
  } catch {
    return [];
  }
};

test('the real Status page with made-up logins', async () => {
  await add('pics-one', 'claude-code', 'ferretry');
  await add('pics-two', 'claude-code', 'ferretry');
  await add('pics-three', 'codex', 'ferretry');
  const credDir = join(world.daemon.home, 'state', 'logins', 'credentials');
  console.log(
    `TREE ${tree(credDir)
      .map(path => path.replace(world.daemon.home, '~'))
      .join(' | ')}`,
  );
  const now = Date.now();
  const window = (usedPercent: number, ahead: number) => ({ usedPercent, resetAt: now + ahead });
  const readings: Record<string, object> = {
    'pics-one': {
      version: 1,
      source: 'claude-statusline',
      at: now,
      fiveHour: window(30, 3_600_000),
      weekly: window(100, 3 * 86_400_000),
    },
    'pics-two': {
      version: 1,
      source: 'claude-statusline',
      at: now,
      fiveHour: window(100, 80 * 60_000),
      weekly: window(40, 3 * 86_400_000),
    },
  };
  for (const [id, record] of Object.entries(readings)) {
    mkdirSync(join(credDir, id), { recursive: true, mode: 0o700 });
    writeFileSync(join(credDir, id, 'usage.json'), JSON.stringify(record), { mode: 0o600 });
    const oauth = {
      accessToken: 'fake-a',
      refreshToken: 'fake-r',
      expiresAt: now + 86_400_000,
      subscriptionType: 'max',
      rateLimitTier: id === 'pics-one' ? 'default_claude_max_20x' : 'default_claude_max_5x',
    };
    writeFileSync(join(credDir, id, '.credentials.json'), JSON.stringify({ claudeAiOauth: oauth }), { mode: 0o600 });
  }
  // Invented history: a reading every 3 hours for 14 days, each login climbing by steps that follow a fixed rule; the week renews every 7 days.
  const history: Record<string, [number, number, number][]> = {};
  const rule = (seed: number, perStep: number, days = 14): [number, number, number][] => {
    const rows: [number, number, number][] = [];
    const start = now - days * 86_400_000;
    let used = 5;
    for (let step = 0; step <= days * 8; step += 1) {
      const at = start + step * 3 * 3_600_000;
      const week = Math.floor(step / 56);
      if (step % 56 === 0 && step > 0) used = 3;
      const hour = (step * 3) % 24;
      const awake = hour >= 8 && hour < 22 ? 1 : 0.2;
      used = Math.min(100, used + awake * perStep * (1 + ((step * seed) % 5)));
      rows.push([at, Math.round(used * 10) / 10, start + (week + 1) * 7 * 86_400_000]);
    }
    return rows;
  };
  history['pics-one'] = rule(3, 0.7, 3);
  history['pics-two'] = rule(7, 0.4);
  history['pics-three'] = rule(2, 0.5);
  mkdirSync(join(world.daemon.home, 'state', 'logins'), { recursive: true });
  writeFileSync(
    join(world.daemon.home, 'state', 'logins', 'quota-history.json'),
    JSON.stringify({ format: 1, logins: history }),
  );
  const burn = await world.adminCall('GET', '/v1/logins/burn');
  console.log(`BURN ${burn.status} ${burn.text.slice(0, 400)}`);
  const list = await world.adminCall('GET', '/v1/logins');
  console.log(`LOGINS ${list.status} ${list.text.slice(0, 900)}`);
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/status`);
      await page.waitForLoadState('load');
      await page.waitForSelector('.fy-status__bars', { timeout: 30_000 });
      await page.waitForTimeout(2_500);
      const rows = page.locator('.fy-status__bars');
      const days = rows.nth(1);
      const block = page.locator('.fy-status__burn').nth(1);
      const bars = days.locator('.fy-status__bar');
      const count = await bars.count();
      const say = async (step: string): Promise<void> => {
        const read = await page.evaluate(() => {
          const pick = document.querySelectorAll('[data-status-burn-pick]')[1] as HTMLElement | undefined;
          const box = pick?.getBoundingClientRect();
          return {
            text: pick?.textContent ?? null,
            right: box === undefined ? null : Math.round(box.right),
            left: box === undefined ? null : Math.round(box.left),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            wrapped: pick === undefined ? null : Math.round(pick.getBoundingClientRect().height),
          };
        });
        console.log(`HOVER ${scheme} ${width} ${step} ${JSON.stringify(read)}`);
        expect(read.overflow, 'the page does not grow sideways').toBeLessThanOrEqual(0);
        if (read.right !== null) expect(read.right, 'the words stay inside the window').toBeLessThanOrEqual(width);
        await block.screenshot({ path: `${dir}/hover-${scheme}-${width}-${step}.png` });
      };
      await block.scrollIntoViewIfNeeded();
      await bars.nth(count - 1).dispatchEvent('pointerdown');
      await say('press-last');
      await bars.nth(0).dispatchEvent('pointerdown');
      await say('press-first');
      await page.mouse.move(0, 0);
      await days.focus();
      await say('focus');
      await page.keyboard.press('ArrowLeft');
      await say('arrow-left');
      await page.keyboard.press('Home');
      await say('home');
      await page.keyboard.press('End');
      await say('end');
    }
});
