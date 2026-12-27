import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { fakeHarness } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World; let page: Page; let folder: string; let harness: Awaited<ReturnType<typeof fakeHarness>>; let realPath = '';
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  folder = await mkdtemp(tmpdir() + '/garden-');
  world = await startWorld({ seed: 11, talk: true, board: false });
  // Every start of this walk is the stand-in's: the computer's PATH is the stand-in folder alone, until the world is stopped.
  harness = await fakeHarness(); realPath = process.env.PATH ?? ''; process.env.PATH = harness.dir;
  console.log('PRESS RUNTIMES ' + ((await world.adminCall('GET', '/v1/runtimes')).text.match(/"launch":.{0,160}/gu) ?? ['none']).join());
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  // Whatever is offered on the first page is put away, the one on top first.
  for (let at = 0; at < 6; at += 1) {
    await page.waitForTimeout(1_500);
    const all = page.getByRole('button', { name: 'Not now' }); const n = await all.count(); if (n === 0) break;
    console.log('PRESS OFFERS ' + n + ' ' + JSON.stringify((await page.locator('[role="dialog"], [data-first-passkey-offer]').allInnerTexts()).map(x => x.slice(0, 160))));
    for (let i = n - 1; i >= 0; i -= 1) await all.nth(i).click({ timeout: 2_500 }).catch(() => undefined);
  }
});
afterAll(async () => { process.env.PATH = realPath; await world?.stop(); await harness?.remove(); });
const shot = async (name: string) => { if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 55 }); };
const box = () => page.locator('#fy-new-ferret-prompt');
const drawn = async () => { await page.locator('[data-new-ferret-form="drawn"]').waitFor({ timeout: 60_000 }); await page.waitForTimeout(1_200); };
const reload = async () => { await page.reload(); await drawn(); };
const kept = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('fy:ferrets:new-ferret')).map(([, v]) => v).join());
const wide = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
for (const size of [{ name: '390', width: 390, height: 844 }, { name: '1280', width: 1280, height: 900 }])
  test(`New ferret keeps what was typed, at ${size.name}`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const url = world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/new';
    await page.goto(url); await drawn(); await box().fill('');
    await box().click(); await page.keyboard.type('Dig the north bed and sow the beans.');
    await reload();
    console.log('PRESS WORDS ' + JSON.stringify(await box().inputValue()) + ' WIDE ' + (await wide()));
    expect(await box().inputValue()).toBe('Dig the north bed and sow the beans.'); await shot('nf-back-' + size.name);
    // The connection goes and comes back while the page stands open: no reload, the words are there.
    await page.evaluate(() => { (window as unknown as { same: number }).same = 1; });
    world.blackout(); await page.waitForTimeout(12_000); world.endBlackout(); await page.waitForTimeout(8_000); await drawn();
    console.log('PRESS LINK BACK ' + JSON.stringify(await box().inputValue()) + ' SAME PAGE ' + (await page.evaluate(() => (window as unknown as { same?: number }).same === 1)));
    expect(await box().inputValue()).toBe('Dig the north bed and sow the beans.');
    await box().fill(''); await reload(); expect(await box().inputValue()).toBe('');
    const long = 'Water the beans. '.repeat(6_000);
    await box().fill(long); await reload(); expect((await box().inputValue()).length).toBe(long.length);
    // A link names a folder; it stands again after a reload, and the words stay when the same link is pressed again.
    await page.goto(url + '?folder=' + encodeURIComponent('/work/pond')); await drawn(); await box().fill('Clean the pond.'); await reload();
    const entry = () => page.evaluate(() => JSON.stringify(history.state)); const one = await entry(); await reload();
    expect(await entry()).toBe(one); expect(await box().inputValue()).toBe('Clean the pond.');
    await page.goto(url + '?folder=' + encodeURIComponent('/work/lawn')); await drawn();
    console.log('PRESS LINK ' + JSON.stringify(await box().inputValue()) + ' LAWN ' + (await page.locator('body').innerText()).includes('/work/lawn'));
    expect(await box().inputValue()).toBe('Clean the pond.'); expect(await page.locator('body').innerText()).toContain('/work/lawn');
    await box().fill('Go to a folder that is not there.');
    await page.goto(url + '?folder=' + encodeURIComponent('/nowhere/garden')); await drawn();
    expect(await box().inputValue()).toBe('Go to a folder that is not there.');
    const start = page.getByRole('button', { name: 'Start ferret' });
    console.log('PRESS CAN START ' + (await start.isEnabled()) + ' ' + JSON.stringify(await page.evaluate(() => document.body.innerText)).slice(0, 900)); await shot('nf-start-' + size.name);
    await start.click(); await page.locator('[role="alert"]').first().waitFor({ timeout: 60_000 });
    console.log('PRESS REFUSED ' + (await page.locator('[role="alert"]').first().innerText())); await shot('nf-refused-' + size.name);
    await reload(); expect(await box().inputValue()).toBe('Go to a folder that is not there.');
    // A start that goes: the page is loaded again in the middle of it, the same press again, one ferret.
    const count = async () => (JSON.parse((await world.adminCall('GET', '/v1/ferrets')).text) as unknown[]).length;
    await page.goto(url + '?folder=' + encodeURIComponent(folder)); await drawn(); await box().fill('Sow the beans.');
    await page.locator('#fy-new-ferret-mode').click(); await page.getByRole('option', { name: /Interactive/u }).first().click(); await page.waitForTimeout(500);
    console.log('PRESS MODE ' + (await page.locator('#fy-new-ferret-mode').innerText()));
    const before = await count();
    // The press reaches the computer, its answer is lost, and the page is loaded again: a reload in the middle of a start.
    world.blackoutReplies(); await start.click(); await page.waitForTimeout(4_000);
    console.log('PRESS SENT ' + (await kept()).includes('requestId') + ' FERRETS ' + (await count()));
    world.endBlackout(); await reload(); await page.waitForTimeout(2_000);
    console.log('PRESS MODE AFTER ' + (await page.locator('#fy-new-ferret-mode').innerText()) + ' FERRETS ' + (await count()));
    console.log('PRESS MIDDLE ' + JSON.stringify(await box().inputValue()) + ' ' + (await kept()).slice(0, 500)); await shot('nf-middle-' + size.name);
    const line = page.locator('[data-new-ferret-notice]');
    if (await line.count() === 0) { await start.click(); await Promise.race([page.waitForURL(/ferrets\/.*chat|\/f\//u, { timeout: 90_000 }), page.locator('[role="alert"], [data-new-ferret-notice]').first().waitFor({ timeout: 90_000 })]); }
    console.log('PRESS AFTER ' + page.url().replace(world.siteOrigin, '') + ' ' + (await page.locator('[role="alert"], [data-new-ferret-notice]').allInnerTexts()).join('|') + ' FERRETS ' + before + ' -> ' + (await count()));
    await page.waitForTimeout(1_500); await shot('nf-after-' + size.name);
    expect(await count()).toBeLessThanOrEqual(before + 1);
    await page.goto(url); await drawn(); console.log('PRESS NEXT ' + JSON.stringify(await box().inputValue()));
  });
