/** Throwaway: pictures of the open ask with made-up words. Never merged. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR ?? '/tmp/fy-agenda-look/x';
const after = process.env.FY_AGENDA_AFTER === '1';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];
const ids: Record<string, string> = {};

const raise = async (key: string, item: Record<string, unknown>): Promise<void> => {
  const call = world.adminCall as (m: string, p: string, b: unknown, f: string) => Promise<{ status: number; text: string }>;
  const answered = await call('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'add', ...item }, TALK_FERRET);
  if (answered.status !== 200) throw new Error(`raising ${key} answered ${answered.status}: ${answered.text.slice(0, 600)}`);
  const items = (JSON.parse(answered.text) as { items: { id: string }[] }).items;
  const fresh = items.map(each => each.id).find(id => !Object.values(ids).includes(id));
  if (fresh === undefined) throw new Error(`raising ${key} made no item`);
  ids[key] = fresh;
};

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  await raise('choice', {
    title: 'Where the holiday photos live',
    subject: 'Which place should the 2,140 holiday photos move to before the old disk is switched off on Friday?',
    why: 'The old disk is nearly full and gets switched off on Friday.',
    premise: ['All holiday photos are on the old disk', 'It has 3 GB free', 'It is switched off on Friday'],
    context:
      'The photos go back to 2014 and take 180 GB. The home server has 900 GB free and is backed up every night. The cloud folder is easier to open on a phone, but it costs 3 dollars a month and the first upload takes about two days. I copied ten photos to both places and opened them on a phone: both worked. The dates and places stay in the pictures either way. Nothing is deleted from the old disk until you say the new place looks right.',
    whereWeAre: '- Counted: **2,140 photos**, 180 GB\n- Ten test copies opened fine\n- Waiting for your pick, then about 2 hours of work',
    howToResolve: 'Pick one place. I start the copy at once and tell you when it is done.',
    ask: {
      kind: 'multiple-choice',
      options: [
        { label: 'Home server', description: 'Free, backed up every night, done today.' },
        { label: 'Cloud folder', description: '3 dollars a month, about two days to upload.' },
        { label: 'Both', description: 'Safest, and the most work: about two days.' },
      ],
    },
    recommendation: { decision: 'Home server', why: 'it is free, has room for years, and is ready before Friday.' },
    tabs: [{ id: 'numbers', name: 'Numbers', body: '| Place | Cost | Time |\n| --- | --- | --- |\n| Home server | 0 | 2 hours |\n| Cloud folder | 3 dollars a month | 2 days |' }],
  });
  await raise('question', {
    title: 'Name for the recipe book',
    subject: 'What should the printed recipe book be called?',
    why: 'The cover is the last page that is missing.',
    premise: ['The 48 recipes are laid out', 'The printer needs the cover by Monday'],
    whereWeAre: '- 48 recipes, all with a picture\n- Only the cover is empty',
    howToResolve: 'A few words are enough. I put them on the cover and show you the page.',
    ask: { kind: 'open-question' },
    recommendation: { decision: 'Sunday Table', why: 'most of the recipes are for a slow Sunday.' },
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
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop();
});


/** The item as the MACHINE has it: byte for byte the same means nothing was sent about it. */
const stored = async (key: string): Promise<string> => {
  const call = world.adminCall as (m: string, p: string, b: unknown, f: string) => Promise<{ status: number; text: string }>;
  const read = await call('GET', `/v1/ferrets/${TALK_FERRET}/agenda/${ids[key]}`, undefined, TALK_FERRET);
  if (read.status !== 200) throw new Error(`reading ${key}: ${read.status} ${read.text.slice(0, 300)}`);
  return read.text;
};
const row = (key: string) => page.locator(`.fy-inbox-row[data-ask="${ids[key]}"]`);
const editor = () => page.locator('.fy-ask-page [data-live-editor]');
const tapInto = async (key: string): Promise<void> => {
  await row(key).locator('.fy-ask-row__open').tap({ timeout: 60_000 });
  await editor().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1_000);
};
/** A finger scrolls to it and taps: Playwright refuses the tap when something else lies over the button. */
const press = async (selector: string): Promise<void> => {
  const button = page.locator(selector);
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  console.log('PRESS', selector, box === null ? 'no box' : `${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)}`);
  await button.tap({ timeout: 15_000 });
};

test('Skip and Not needed with a finger at 390x844', async () => {
  expect(await page.evaluate(() => [window.innerWidth, navigator.maxTouchPoints > 0, document.querySelector('#fy-portrait-gate') === null])).toEqual([390, true, true]);
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await row('choice').waitFor({ timeout: 90_000 });
  const before = await stored('choice');

  await tapInto('choice');
  await editor().tap();
  await page.keyboard.type('half a thought');
  await page.waitForTimeout(800);
  await press('[data-ask-skip]');
  await row('choice').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3_000);
  expect(await stored('choice')).toBe(before);
  console.log('STEP Skip: back in the list, the item is still there, the machine has it unchanged');

  await tapInto('choice');
  expect((await editor().innerText()).trim()).toBe('half a thought');
  await shoot('press-1-words-kept');
  console.log('STEP the words are still in the box');

  await press('[data-ask-not-needed]');
  await page.locator('[data-ask-closing]').waitFor({ timeout: 10_000 });
  await shoot('press-2-asked');
  await press('[data-ask-keep]');
  await page.locator('[data-ask-closing]').waitFor({ state: 'detached', timeout: 10_000 });
  await page.waitForTimeout(3_000);
  expect(await stored('choice')).toBe(before);
  console.log('STEP Keep it open: nothing changed on the machine');

  await press('[data-ask-not-needed]');
  await press('[data-ask-close-it]');
  await page.locator('[data-ask-sent]').waitFor({ timeout: 30_000 });
  await shoot('press-3-closed');
  console.log('STEP says', JSON.stringify(await page.locator('[data-ask-sent]').innerText()));
  const closed = await stored('choice');
  expect(closed).not.toBe(before);
  expect(closed).toContain('half a thought');
  console.log('STORED', closed.replaceAll(/\s+/gu, ' ').slice(0, 1_800));

  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await row('question').waitFor({ timeout: 90_000 });
  await page.waitForTimeout(3_000);
  expect(await row('choice').count()).toBe(0);
  expect(await row('question').count()).toBe(1);
  await shoot('press-4-list');
  console.log('STEP the closed item left the list, the other one stays');
});

const shoot = (name: string) => page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
