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


const heard = async (): Promise<string> => {
  if (world.talk === undefined) throw new Error('no talking ferret');
  const file = Bun.file(world.talk.transcript.file());
  return (await file.exists()) ? await file.text() : '';
};
/** The way to the FERRET, not to the outbox: its own transcript has the line. */
const arrives = async (mark: string): Promise<string | undefined> => {
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    const line = (await heard()).split('\n').find(each => each.includes(mark));
    if (line !== undefined) return line;
    await Bun.sleep(500);
  }
  return undefined;
};
const sendButton = () => page.locator('.fy-ask-page [data-composer-send]');
const typeWords = async (words: string): Promise<void> => {
  await editor().tap();
  await page.keyboard.type(words, { delay: 25 });
  await page.waitForTimeout(600);
  console.log('BOX', JSON.stringify(await editor().innerText()), 'send disabled:', await sendButton().isDisabled());
};
const says = async (): Promise<string> =>
  (await page.locator('[data-ask-hint],[data-ask-sent],[data-ask-refused],[data-ask-in-words]').allInnerTexts()).join(' | ');
const list = async (key: string): Promise<void> => {
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await row(key).waitFor({ timeout: 90_000 });
};
const report = async (name: string, mark: string): Promise<boolean> => {
  await page.waitForTimeout(1_000);
  console.log('SAYS', name, JSON.stringify(await says()));
  await shoot(`words-${name}`);
  const line = await arrives(mark);
  console.log(line === undefined ? 'STEP NOT ARRIVED' : 'STEP ARRIVED', name, (line ?? (await heard()).slice(-900)).slice(0, 900));
  if (line !== undefined) {
    await Bun.sleep(1_500);
    world.talk?.transcript.append([`Thank you, noted (${name}).`]);
    await Bun.sleep(6_000);
  } else {
    const call = world.adminCall as (m: string, p: string) => Promise<{ status: number; text: string }>;
    for (const path of ['queue', 'sends']) {
      const read = await call('GET', `/v1/ferrets/${TALK_FERRET}/${path}`);
      console.log('STEP waits', path, read.status, read.text.replaceAll(/\s+/gu, ' ').slice(0, 1_400));
    }
  }
  return line !== undefined;
};

test('own words reach the ferret from the ask page at 390x844', async () => {
  const got: Record<string, boolean> = {};
  await list('choice');
  await tapInto('choice');
  await page.evaluate(() => {
    const box = document.querySelector('.fy-ask-page [data-live-editor]');
    const inner = box?.matches('[contenteditable="true"]') === true ? box : box?.querySelector('[contenteditable="true"], textarea');
    if (inner instanceof HTMLTextAreaElement) inner.value = 'SCRIPTWORDS';
    else if (inner != null) inner.textContent = 'SCRIPTWORDS';
  });
  await page.waitForTimeout(800);
  console.log('STEP control, set by script: send disabled', await sendButton().isDisabled(), JSON.stringify(await editor().innerText()));
  await list('question');
  await tapInto('question');
  await typeWords('OWNWORDSTHREE Sunday Table');
  await press('.fy-ask-page [data-composer-send]');
  got.answer = await report('3-answer', 'OWNWORDSTHREE');
  await list('choice');
  await tapInto('choice');
  await typeWords('OWNWORDSONE do the dates stay');
  await press('.fy-ask-page [data-composer-send]');
  got.message = await report('1-message', 'OWNWORDSONE');
  console.log('STEP item still open:', (await stored('choice')).replaceAll(/\s+/gu, '').includes('"status":"open"'), (await stored('choice')).replaceAll(/\s+/gu, ' ').slice(0, 300));

  await list('choice');
  await tapInto('choice');
  await typeWords('OWNWORDSTWO but keep the videos');
  await page.getByRole('button', { name: /^Home server/ }).first().scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: /^Home server/ }).first().tap({ timeout: 15_000 });
  got.option = await report('2-option', 'OWNWORDSTWO');

  console.log('STEP result', JSON.stringify(got));
  expect(got).toEqual({ message: true, option: true, answer: true });
});

const shoot = (name: string) => page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
