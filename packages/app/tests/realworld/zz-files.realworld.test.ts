/** Throwaway: pictures of the open ask with made-up words. Never merged. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync, statSync } from 'node:fs';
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

const shoot = (name: string) => page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** What the ferret's pane was typed so far: every typed line the fake harness recorded as a user message. */
const typedLines = (): string[] =>
  readFileSync(world.talk!.transcript.file(), 'utf8')
    .split('\n')
    .filter(line => line.includes('"type":"user"'))
    .map(line => (JSON.parse(line) as { message: { content: { text: string }[] } }).message.content[0]?.text ?? '');

const waitTyped = async (needle: string): Promise<string[]> => {
  for (let turn = 0; turn < 120; turn += 1) {
    const lines = typedLines();
    if (lines.some(line => line.includes(needle))) return lines;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`the ferret never got a line with "${needle}": ${JSON.stringify(typedLines()).slice(0, 1500)}`);
};

test('choice on an old item with a picture in the box: the files go first, then the answer, and the file is on the disk', async () => {
  // The ferret ends its turn after every message it gets, so the next one can land.
  let replied = 0;
  const replier = setInterval(() => {
    try {
      const count = typedLines().length;
      if (count > replied) {
        replied = count;
        world.talk!.transcript.append(['Got it.']);
      }
    } catch {
      /* the transcript is not there yet */
    }
  }, 1_500);
  try {
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
    await row('choice').waitFor({ timeout: 90_000 });
    await tapInto('choice');
    await writeFile('/tmp/zz-holiday-photo.png', PNG);
    await page.locator('.fy-ask-page input[type=file]').last().setInputFiles('/tmp/zz-holiday-photo.png');
    await page.waitForTimeout(4_000);
    await shoot('files-1-file-in-box');
    await press('[data-recommended]');
    await page.locator('[data-ask-sent], [data-ask-hint], [data-ask-refused]').first().waitFor({ timeout: 60_000 });
    for (let turn = 0; turn < 40 && typedLines().length < 2; turn += 1) await page.waitForTimeout(1_000);
    await shoot('files-2-after-press');
    for (const sel of ['[data-ask-sent]', '[data-ask-hint]', '[data-ask-refused]']) console.log('STEP', sel, JSON.stringify(await page.locator(sel).allInnerTexts()));
    const lines = typedLines();
    console.log('PRESS ferret got', lines.length, 'lines:', JSON.stringify(lines).slice(0, 1400));
    const filesAt = lines.findIndex(line => line.includes('Files for my answer to'));
    const answerAt = lines.findIndex((line, index) => index > filesAt && /Home server|answer/iu.test(line));
    console.log('STEP files message at', filesAt, ', answer at', answerAt);
    const home = world.talk!.transcript.file().split('/state/')[0];
    const found = Bun.spawnSync(['find', home, '-type', 'f', '-size', `${PNG.length}c`]).stdout.toString().trim().split('\n').filter(file => file !== '' && readFileSync(file).equals(PNG));
    console.log('STEP byte-for-byte copies of the picture:', JSON.stringify(found));
    expect(found.length).toBeGreaterThan(0);
    expect(filesAt).toBeGreaterThanOrEqual(0);
    expect(answerAt).toBeGreaterThan(filesAt);
  } finally {
    clearInterval(replier);
  }
});
