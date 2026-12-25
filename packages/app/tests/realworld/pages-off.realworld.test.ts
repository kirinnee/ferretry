/**
 * PAGES WITH PLUGINS OFF (hand E): real daemon + real Chrome, one start per combination, throwaway and made-up.
 * FY_PAGES_COMBO = name of the start, FY_PAGES_PLUGINS = text of config/plugins.yaml (written before the first real start).
 * Prints  PAGE <combo> <width> | <path> | <verdict> | <detail>  and saves a JPEG per page in FY_WALK_SHOTS.
 */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const combo = process.env.FY_PAGES_COMBO ?? 'x';
const shots = process.env.FY_WALK_SHOTS ?? '/tmp/fy-pages-shots';
let world: World;
let page: Page;
let context: BrowserContext;
const errors: string[] = [];
const line = (width: number, path: string, verdict: string, detail = ''): void =>
  console.log(`PAGE ${combo} ${String(width)} | ${path} | ${verdict} | ${detail.replace(/\s+/gu, ' ').slice(0, 900)}`);

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  await page.goto(target.url);
  await page.evaluate(f => {
    window.location.hash = f;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});
afterAll(async () => {
  await context?.close().catch(() => undefined);
  await world?.stop().catch(() => undefined);
});

const look = async (width: number, suffix: string): Promise<void> => {
  const path = suffix === "" ? "(home)" : suffix;
  const before = errors.length;
  try {
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${suffix}`);
    await page.waitForLoadState('load'); await page.waitForTimeout(1500);
    await page.waitForTimeout(1200);
    const later = page.getByRole('button', { name: 'Not now' }).first();
    if ((await later.count()) > 0) await later.click({ timeout: 3_000 }).catch(() => undefined);
    const facts = await page.evaluate(() => {
      const root = document.documentElement;
      const text = document.body.innerText.trim();
      const visible = (el: Element) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      };
      const buttons = Array.from(document.querySelectorAll('button, [role=button], a')).filter(visible);
      const disabled = buttons.filter(b => (b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true');
      return {
        url: location.pathname,
        chars: text.length,
        head: text.slice(0, 160),
        sideways: root.scrollWidth > window.innerWidth + 1,
        raw: /\bundefined\b|\[object |\bNaN\b|\bnull\b/u.test(text),
        uuid: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.test(text),
        errorScreen: /something went wrong|unexpected error|not found|404/iu.test(text),
        buttons: buttons.length,
        disabled: disabled.length,
        labels: buttons.slice(0, 14).map(b => (b.textContent ?? '').trim().slice(0, 24)).filter(x => x !== ''),
      };
    });
    const bad: string[] = [];
    if (facts.sideways) bad.push('sideways scroll');
    if (facts.raw) bad.push('raw word (undefined/null/NaN/[object])');
    if (facts.uuid) bad.push('raw id visible');
    if (facts.errorScreen) bad.push('error / not-found words');
    if (facts.chars < 40) bad.push(`EMPTY: only ${String(facts.chars)} characters`);
    const fresh = errors.slice(before);
    if (fresh.length > 0) bad.push(`console: ${fresh.join(' / ')}`);
    line(width, path, bad.length === 0 ? 'ok' : `BAD ${bad.join('; ')}`, `->${facts.url} chars=${String(facts.chars)} buttons=${String(facts.buttons)} disabled=${String(facts.disabled)} labels=[${facts.labels.join(' | ')}] text="${facts.head}"`);
    await page.screenshot({ path: `${shots}/${combo}-${String(width)}-${path.replace(/[^a-z0-9]+/giu, '_').slice(0, 40)}.jpg`, type: 'jpeg', quality: 60 });
  } catch (error) {
    line(width, path, 'FAIL', error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error));
  }
};

test('pages at 390 and 1280', async () => {
  const inv = await world.adminCall('GET', '/v1/plugins');
  try {
    const plugins = (JSON.parse(inv.text) as { plugins: { id: string; on: boolean }[] }).plugins;
    console.log('PLUGINS ' + combo + ' | ' + plugins.map(p => p.id + '=' + (p.on ? 'on' : 'OFF')).join(' '));
  } catch {
    console.log('PLUGINS ' + combo + ' | unreadable: ' + inv.text.slice(0, 200));
  }
  const yamlRead = await world.adminCall('GET', '/v1/config/file?path=plugins.yaml');
  console.log('PLUGINSYAML ' + combo + ' | ' + yamlRead.text.replace(/\s+/gu, ' ').slice(0, 300));
  const base = `/d/${encodeURIComponent(world.daemonId)}`;
  await page.goto(`${world.siteOrigin}${base}`);
  await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  await page.waitForTimeout(1500);
  const links: { href: string; label: string }[] = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href^="/d/"]')).map(a => ({
      href: (a as HTMLAnchorElement).getAttribute('href') ?? '',
      label: (a.textContent ?? '').trim().slice(0, 30),
    })),
  );
  console.log(`NAV ${combo} | ${links.map(l => `${l.label}=${l.href.replace(base, '')}`).join(' ; ')}`);
  const wanted = ['', '/inbox', '/agenda', '/topics', '/board', '/board/all', `/ferrets/${TALK_FERRET}/chat`, '/settings', '/settings/machine'];
  const fromNav = links.map(l => l.href.replace(base, '')).filter(p => p !== '' && !wanted.includes(p));
  const paths = [...new Set([...wanted, ...fromNav.slice(0, 8)])];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const path of paths) await look(width, path);
  }
});
