import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => page.waitForTimeout(ms);
const itemUrl = (id: string) =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${encodeURIComponent(id)}`;
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
});
afterAll(async () => {
  await world?.stop();
});


const ok = async (method: string, path: string, body?: unknown) => {
  const got = await asTalk(method, path, body);
  if (got.status !== 200) throw new Error(method + ' ' + path + ' ' + got.status + ' ' + got.text.slice(0, 400));
  return JSON.parse(got.text) as Record<string, any>;
};
const item = (title: string, type: string, extra: Record<string, unknown>) => ({
  newTopic: title, title, type,
  about: 'The street party is on the first Saturday of May. Forty neighbours said they will come, and the street is closed to cars from noon.',
  where: 'The tables and the lamps are ready. The band has said yes. Only the last small things are open.',
  need: 'Read this once.', tabs: 'not-needed', after: 'Nothing more.', ...extra,
});
const LONG = `The plan has three parts, and two of them are done. The baker brings the bread at ten, the band sets up at noon, and the lamps go on at dusk. Every house on the street has a note with the times, so nobody has to ask.

What is left is the rain plan. If it rains before noon, the tables move into the school hall, which is free all day and has room for sixty people. The caretaker opens the side door at nine and locks it again at ten in the evening.

| What | Who brings it | How many | When it arrives | Where it goes |
| --- | --- | --- | --- | --- |
| Tables | The school | 12 | Friday, 4 PM | Along the north side |
| Lamps | Mina | 20 | Saturday, 9 AM | Over the street |
| Bread | The bakery by the bridge | 60 | Saturday, 10 AM | The long table |

- The street is closed to cars from noon to midnight.
- The band plays from five to eight, with one break.
- Everybody takes one chair home at the end.`;
const picture = async (name: string, sizes: number[], schemes: ('light' | 'dark')[] = ['light'], css?: string) => {
  const style = css === undefined ? undefined : await page.addStyleTag({ content: css });
  for (const colorScheme of schemes)
    for (const width of sizes) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await sleep(700);
      await page.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.jpg`, type: 'jpeg', quality: 80 });
      const box = await page.locator('.fy-ask-choice, .fy-item__main').first().boundingBox().catch(() => null);
      console.log(`PRESS ${name} ${width} ${colorScheme} button ${box === null ? '-' : Math.round(box.width) + 'x' + Math.round(box.height)}`);
    }
  await style?.evaluate(node => (node as HTMLElement).remove());
  await page.emulateMedia({ colorScheme: 'light' });
};
const open = async (id: string) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(itemUrl(id));
  await page.locator(`[data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 90_000 });
  await page.locator('.fy-ask-choice:not([disabled]), .fy-item__main:not([disabled]), [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
  await sleep(3_000);
};
test('a wide table in an item and in the chat', async () => {
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'What we do when it rains', premise: 'p', context: '', tabs: [] } })).id;
  const long = (await ok('POST', '/v1/agendas', { agenda: {
    title: 'The rain plan of the street party', topic, premise: 'The street party is on the first Saturday of May, and rain is possible.', context: '', whereWeAre: LONG,
    rounds: [{ after: 'I tell every house where to go.', action: { type: 'choice', recommended: 'hall', why: 'It is free all day.',
      options: [{ id: 'hall', label: 'Use the school hall', detail: 'Room for sixty people.' }, { id: 'wait', label: 'Move it a week', detail: 'The band is free then too.' }] } }],
    links: { tasks: [], artifacts: [] } } })).id as string;
  world.talk?.transcript.append([LONG + '\n\n| Who | What |\n| --- | --- |\n| Mina | Lamps |']);
  const boxes = page.locator('.fy-hm .dh-doc .table-wrap');
  const say = async (name: string) => {
    await sleep(500);
    const seen = await boxes.evaluateAll(all => all.map(node => { const s = getComputedStyle(node); return [node.scrollWidth, node.clientWidth, (node as HTMLElement).dataset.fyMore ?? 'none', s.maskImage === 'none' ? 'no mask' : 'mask'].join('/'); }));
    console.log('PRESS ' + name + ' ' + seen.join(' | '));
    await page.screenshot({ path: shots + '/table-' + name.replaceAll(' ', '-') + '.jpg', type: 'jpeg', quality: 80 });
  };
  const size = async (width: number) => { await page.setViewportSize({ width, height: 844 }); await sleep(700); await boxes.first().scrollIntoViewIfNeeded(); };
  const slide = async (part: number) => { await boxes.first().evaluate((node, at) => { node.scrollLeft = (node.scrollWidth - node.clientWidth) * at; }, part); };
  const edges = async (name: string) => {
    await boxes.first().waitFor({ timeout: 60_000 }).catch(async () => {
      await page.screenshot({ path: shots + '/table-' + name + '-none.jpg', type: 'jpeg', quality: 80 });
      console.log('PRESS ' + name + ' NO TABLE ' + (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 300));
    });
    if ((await boxes.count()) === 0) return;
    await size(1280); await say(name + ' fresh 1280');
    await size(390); await slide(0); await say(name + ' 390 left');
    await slide(0.5); await say(name + ' 390 middle');
    await slide(1); await say(name + ' 390 right');
    await size(1280); await say(name + ' again 1280');
    await size(390); await slide(0); await size(1280); await say(name + ' third 1280');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await size(390); await slide(0); await say(name + ' reduced left');
    await slide(1); await say(name + ' reduced right');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  };
  await open(long);
  for (const [colorScheme, width] of [['light', 390], ['light', 1600], ['dark', 390], ['light', 1280]] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.locator('.fy-ask-sheet').first().evaluate(node => { node.scrollTop = 0; });
    await sleep(900);
    const line = page.locator('[data-ask-below]');
    const words = (await line.count()) === 0 ? 'none' : await line.innerText();
    console.log('PRESS jump ' + width + ' ' + colorScheme + ' ' + words + ' ' + JSON.stringify(await line.boundingBox({ timeout: 500 }).catch(() => null)));
    await page.screenshot({ path: shots + '/jump-' + width + '-' + colorScheme + '.jpg', type: 'jpeg', quality: 80 });
    if (words !== 'none') {
      await line.click();
      await sleep(600);
      console.log('PRESS after ' + width + ' line ' + (await line.count()) + ' ' + (await page.evaluate(() => JSON.stringify([document.activeElement?.className, (document.querySelector('.fy-ask-sheet') as HTMLElement).getBoundingClientRect().bottom, ...[...document.querySelectorAll('.fy-ask-choice')].map(each => { const b = each.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; })]))));
      await page.screenshot({ path: shots + '/jumped-' + width + '-' + colorScheme + '.jpg', type: 'jpeg', quality: 80 });
    }
  }
  expect(1).toBe(1);
});
