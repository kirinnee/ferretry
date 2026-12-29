/** Throwaway: the item's page on the real daemon with the real Board, in pictures. Made-up words. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.FY_ITEM174_SHOTS_DIR ?? '/tmp/marcell-174-real';
const say = (line: string): void => void process.stderr.write(`[item] ${line}\n`);
let world: World;
const as = async (method: string, path: string, body?: unknown, ferret: string | null = LEAD_FERRET) => {
  let answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status === 400 && /too thin/u.test(answer.text))
    answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status > 299) throw new Error(`${method} ${path}: ${answer.status} ${answer.text.slice(0, 500)}`);
  return JSON.parse(answer.text) as Record<string, never>;
};
const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  await page.locator('[data-requests-modal]').waitFor({ timeout: 12_000 }).then(async () => { say('the request window stands over the passkey offer; Later'); await page.getByRole('button', { name: 'Later', exact: true }).filter({ hasText: 'Later' }).last().click({ timeout: 10_000 }); }, () => say('no request window over the offer'));
  await page.waitForTimeout(1_000);
  if (await page.locator('[data-first-passkey-offer]').isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(async error => say('NOT NOW FAILED ' + String(error).slice(0, 300) + ' buttons ' + JSON.stringify(await page.getByRole('button').allInnerTexts())));
  await page.waitForTimeout(4_000); say('4 s after ONE press on Not now, 1 s after Later: ' + new URL(page.url()).pathname);
  if (new URL(page.url()).pathname.startsWith('/pair')) { await page.screenshot({ path: shots + '/stuck-' + width + '.png' }); await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }); await page.waitForTimeout(4_000); say('after a SECOND press: ' + new URL(page.url()).pathname); }
  for (const at of [1, 5, 15, 40]) { await page.waitForTimeout(at * 700); if (!new URL(page.url()).pathname.startsWith('/pair')) break; say('still at pair after ' + at + ': ' + JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 700))); }
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 20_000 });
  return page;
};
const shot = async (page: Page, name: string): Promise<void> => {
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible())
    await notice
      .locator('button')
      .first()
      .click()
      .catch(() => undefined);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/${name}-${colorScheme}.jpg`, type: 'jpeg', quality: 74 });
  }
};
const ids: Record<string, string> = {};
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 28, relay: true, talk: true, board: false });
  const topic = ((await as('POST', '/v1/topics', { topic: { title: 'The gate', premise: 'A new colour.', context: '', tabs: [] } })) as { id: string }).id;
  const idea = ((await as('POST', '/v1/agendas', { item: { topic, links: { tasks: [], artifacts: [] }, tabs: 'not-needed', title: 'Paint the old gate moss green', type: 'choice',
    overview: [{ label: 'My idea', text: 'Paint the old gate moss green' }, { label: 'Now', text: 'The old paint peels and the rust comes through at the hinges' }],
    now: 'The gate at your garden has old paint that peels, and rust comes through. I came past it while I measured the fence.\n\nSay whether I paint it.',
    options: [{ label: 'Paint it', detail: 'One evening of work.' }, { label: 'Leave it', detail: 'Nothing happens.' }], recommended: 'Paint it', why: 'It lasts longer.', after: 'I buy the paint.' }, newItem: { reason: 'a different thing' } })) as { id: string }).id;
  ids.idea = `${LEAD_FERRET}/${idea}`;
  await Bun.write(`${world.daemon.home}/config/plugins.yaml`, 'work: on\nplugins:\n  git-accounts: off\n  shells: off\n  ferretry-harness: off\n');
  for (let turn = 0; turn < 6 && ids.held === undefined; turn += 1) {
    const open = await world.adminCall('GET', '/v1/machine/agenda');
    const board = JSON.parse(open.text) as { items?: { id: string; subject: string }[] };
    const held = board.items?.find(item => /Allow a change/u.test(item.subject));
    if (held !== undefined) ids.held = `machine-agenda/${held.id}`;
    else await Bun.sleep(500);
  }
  say(JSON.stringify(ids));
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});
for (const width of [390, 1280])
  test(`pictures at ${width}`, async () => {
    const page = await paired(width);
    for (const key of ['idea', 'held']) {
      if (key === 'held') {
        await page.getByText('Held change to plugins.yaml').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
        await page.getByRole('button', { name: 'Open', exact: true }).or(page.getByRole('link', { name: 'Open', exact: true })).first().click({ timeout: 60_000 });
        await page.waitForTimeout(2_500);
        say('held at ' + new URL(page.url()).pathname.replace(world.daemonId, 'd'));
      } else await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${ids[key]}`);
      await page.locator('[data-ask-part="now"], [data-ask-part="background"], [data-seg]').first().waitFor({ timeout: 20_000 });
      await pageSettled(page).catch(() => undefined);
      await shot(page, `${key}-${width}`);
      say(`${key} ${width} ${JSON.stringify((await page.locator('[data-ask-page], main').first().innerText()).slice(0, 900))}`);
      say(`lines ${JSON.stringify(await page.locator('[data-item-overview] dt, [data-item-overview] dd p').evaluateAll(all => all.map(each => [each.textContent, Math.round(each.getBoundingClientRect().top * 10) / 10])))}`);
    }
  });
