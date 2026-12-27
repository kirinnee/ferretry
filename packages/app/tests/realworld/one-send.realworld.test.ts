import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => page.waitForTimeout(ms);
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
});
afterAll(async () => { await world?.stop(); });
const ok = async (method: string, path: string, body?: unknown) => {
  const got = await asTalk(method, path, body);
  if (got.status !== 200) throw new Error(method + ' ' + path + ' ' + got.status + ' ' + got.text.slice(0, 600));
  return JSON.parse(got.text) as Record<string, any>;
};
const ITEM = '[data-ask-reply]';
const press = async (path: string) => { await page.evaluate(p => { const a = document.createElement('a'); a.href = p; document.body.append(a); a.click(); a.remove(); }, path); };
const shot = async (name: string) => { if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 55 }); };
const box = () => page.locator(ITEM + ' .fy-composer').locator('[data-placeholder], textarea').first();
const words = () => page.evaluate(w => { const e = document.querySelector(w + ' .fy-composer [data-placeholder], ' + w + ' .fy-composer textarea') as HTMLElement | null; return e === null ? null : ((e as HTMLTextAreaElement).value ?? e.innerText).trim(); }, ITEM);
const arrow = () => page.locator(ITEM + ' [data-composer-send]');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const attach = async (name: string) => {
  await page.locator(ITEM + ' input[type="file"]').last().setInputFiles({ name, mimeType: 'image/png', buffer: PNG });
  await sleep(2_500);
};
/** The newest message the ferret got about an item. */
const got = async (id: string) => {
  const path = '/v1/ferrets/' + encodeURIComponent(TALK_FERRET) + '/sends';
  for (let i = 0; i < 20; i += 1) {
    const rows = (await asTalk('GET', path)).text;
    const at = rows.lastIndexOf('^' + id + ' ');
    if (at > 0) return rows.slice(Math.max(0, at - 30), at + 900);
    await sleep(500);
  }
  return 'NOTHING ' + (await asTalk('GET', path)).text.slice(0, 300);
};
const FIELDS = [
  { id: 'bed', type: 'one', label: 'Which bed is first?', options: [{ label: 'The north bed' }, { label: 'The south bed' }], recommended: ['The north bed'] },
  { id: 'seeds', type: 'text', label: 'Which seeds do you want?' },
  { id: 'helper', type: 'text', label: 'Who helps?' },
];

for (const size of [{ name: '390', width: 390, height: 844 }, { name: '1280', width: 1280, height: 900 }])
  test(`one send at ${size.name}: a pick with words, a form with words, a picture, and a new round`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const topic = await ok('POST', '/v1/topics', { topic: { title: size.name === '390' ? 'The garden behind the house' : 'Kitchen herbs for spring', premise: size.name === '390' ? 'Beds are dug.' : 'Pots are bought.', context: '', tabs: [] } });
    const make = async (title: string, action: unknown) => (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, agenda: { title, topic: topic.id, premise: 'The beds are dug and empty.', context: '', whereWeAre: 'Nothing is sown yet.', rounds: [{ after: 'I sow it.', action }], links: { tasks: [], artifacts: [] } } })).id as string;
    const choice = { type: 'choice', recommended: 'a', why: 'The ground is warm by then.', options: [{ id: 'a', label: 'April' }, { id: 'b', label: 'May' }, { id: 'c', label: 'June' }] };
    const one = await make('Pick the month for sowing', choice);
    const three = await make('Pick the colour of the fence', { ...choice, options: [{ id: 'a', label: 'Green' }, { id: 'b', label: 'White' }, { id: 'c', label: 'Blue' }] });
    const two = await make('How the beds are planted', { type: 'form', fields: FIELDS });
    const base = '/d/' + encodeURIComponent(world.daemonId);
    await page.evaluate(() => { localStorage.setItem('fy:app:theme', JSON.stringify({ format: 1, value: { style: 'paint', palette: 'watercolour', mode: 'dark' } })); });
    await page.goto(world.siteOrigin + base + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat');
    await page.locator('[data-chat-of] .fy-composer').first().waitFor({ timeout: 90_000 }); await sleep(2_000);
    const go = async (id: string) => { await press(base + '/agenda/' + encodeURIComponent(TALK_FERRET) + '/' + encodeURIComponent(id)); await page.locator(`[data-ask="${id}"] ${ITEM} .fy-composer`).waitFor({ timeout: 60_000 }); await sleep(1_500); };
    // JOB 1: pick one of three, with words: one press sends both.
    await go(one); await box().click(); await page.keyboard.type('But only if the frost is over.'); await shot('1-pick-' + size.name);
    await page.locator(`[data-ask="${one}"] [data-answer="b"]`).first().click(); await sleep(1_500);
    const first = await got(one); console.log('PRESS JOB1 ' + first); expect(first).toContain('But only if the frost is over.'); expect(first).toContain('May');
    // JOB 3: a picture on an answer.
    await go(three); await attach('fence.png'); await shot('3-picture-' + size.name);
    await page.locator(`[data-ask="${three}"] [data-answer="a"]`).first().click(); await sleep(2_500);
    const third = await got(three); console.log('PRESS JOB3 ' + third); expect(third).toContain('%attachment:'); expect(third).toMatch(/att_[0-9a-f]+\/fence\.png/u);
    // JOB 2: a form and words; no Send in the form, the arrow asleep, then awake.
    await go(two); expect(await page.locator('[data-form-send]').count()).toBe(0); expect(await arrow().isDisabled()).toBe(true); await shot('2-form-empty-' + size.name);
    await page.locator('[data-form-field="seeds"] textarea').fill('Basil and dill'); await sleep(300); expect(await arrow().isDisabled()).toBe(false);
    await page.locator('[data-form-field="helper"] textarea').fill('Nobody yet'); await sleep(900); await shot('2-form-filled-' + size.name);
    // The ferret writes a new round while it is half filled: one question stays, one goes, one is new.
    const read = await ok('GET', '/v1/agendas/' + two);
    const { rounds, ...rest } = read.agenda;
    const next = { after: 'I sow the rest.', action: { type: 'form', fields: [FIELDS[1], { id: 'water', type: 'yesno', label: 'Water it in the evening?' }] } };
    const put = await asTalk('PUT', '/v1/agendas/' + two, { etag: read.etag, agenda: { ...rest, premise: 'The north bed is full now, the south one is still empty.', whereWeAre: 'The north bed is sown.', rounds: [...rounds.slice(0, -1), next] } });
    console.log('PRESS PUT ' + put.status + ' ' + put.text.slice(0, 300)); await sleep(3_500);
    const now = await page.evaluate(() => ({ seeds: (document.querySelector('[data-form-field="seeds"] textarea') as HTMLTextAreaElement | null)?.value, before: document.querySelectorAll('[data-from-before]').length, quoted: document.body.innerText.includes('You had typed'), note: document.querySelector('[data-composer-app-note]')?.textContent }));
    console.log('PRESS ROUND2 ' + JSON.stringify(now) + ' BOX ' + JSON.stringify(await words())); await shot('4-round-two-' + size.name);
    expect(await page.locator('[data-left-words]').count(), 'no block quotes them').toBe(0); expect(now.seeds).toBe('Basil and dill'); expect(now.quoted).toBe(false); expect(await words()).toContain('Nobody yet');
    // A reload: nothing twice, nothing gone.
    await page.reload(); await page.locator(`[data-ask="${two}"] ${ITEM} .fy-composer`).waitFor({ timeout: 90_000 }); await sleep(4_000);
    const text = (await words()) ?? ''; console.log('PRESS RELOAD ' + JSON.stringify(text)); expect(text.split('Nobody yet').length).toBe(2);
    expect(await page.locator('[data-form-field="seeds"] textarea').inputValue()).toBe('Basil and dill');
    const line = await page.locator('[data-composer-app-note]').first().textContent({ timeout: 10_000 }); console.log('PRESS LINE ' + line); expect(line).toContain('Take it out'); await shot('6-reload-' + size.name);
    await arrow().click(); await sleep(2_500);
    const second = await got(two); console.log('PRESS JOB2 ' + second); expect(second).toContain('Basil and dill'); expect(second).toContain('Nobody yet');
    await shot('5-after-' + size.name);
  });
