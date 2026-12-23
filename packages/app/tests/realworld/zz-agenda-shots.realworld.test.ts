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
  const read = await (world.adminCall as (m: string, p: string, b?: unknown) => Promise<{ status: number; text: string }>)('GET', `/v1/ferrets/${TALK_FERRET}`);
  const { folder } = JSON.parse(read.text) as { folder: string };
  await mkdir(`${folder}/.claude`, { recursive: true });
  await Bun.write(
    `${folder}/.claude/settings.json`,
    JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'bun run format' }] }],
        PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'bun run lint -- --quiet' }] }],
      },
    }),
  );
  await raise('approve', {
    title: 'Approve 2 commands in `recipe-book`',
    subject: 'Approve the commands of this repository?',
    why: '`.claude/settings.json` would run commands. The ferret waits and starts by itself once you approve.',
    premise: ['The repository brings its own commands'],
    howToResolve: 'Read the commands, then approve them.',
    ask: { kind: 'open-question' },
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

const sizes = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: 'fold', width: 720, height: 900, touch: true },
  { name: '1280', width: 1280, height: 800, touch: false },
] as const;
const shoot = (name: string) => page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });

for (const size of sizes)
  test(`pictures at ${size.name}`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: size.touch });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: size.width,
      height: size.height,
      deviceScaleFactor: 1,
      mobile: size.touch,
    });
    const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
    await page.goto(chatUrl(world));
    await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(1_500);
    await shoot(`chat-${size.name}`);
    for (const key of ['approve']) {
      await page.goto(`${base}/${TALK_FERRET}/${ids[key]}`);
      await page.locator('[data-ask]').first().waitFor({ timeout: 90_000 });
      if (after) await page.locator('.fy-ask-page [data-live-editor]').waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2_000);
      await shoot(`${key}-${size.name}`);
      if (!after) continue;
      const boxes = await page.evaluate(() =>
        ['.fy-ask-page', '.fy-ask-sheet', '.fy-ask-need', '.fy-ask-reply', '.fy-ask-head__close'].map(sel => {
          const el = document.querySelector(sel);
          const b = el?.getBoundingClientRect();
          return `${sel} ${b === undefined ? 'none' : [b.x, b.y, b.width, b.height].map(Math.round).join(',')} scroll ${el?.scrollHeight ?? 0}`;
        }),
      );
      console.log(size.name, key, boxes.join(' | '), 'sideways', await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
      await page.locator('.fy-ask-sheet').evaluate(el => el.scrollTo(0, el.scrollHeight));
      await page.waitForTimeout(400);
      await shoot(`${key}-end-${size.name}`);
      if (key !== 'choice') continue;
      await page.locator('[data-ask-later]').click();
      await page.waitForTimeout(400);
      await shoot(`later-${size.name}`);
      await page.keyboard.press('Escape');
      await page.locator('.fy-ask-sheet').evaluate(el => el.scrollTo(0, 0));
      await page.locator('[data-ask-about="where"]').click();
      await page.waitForTimeout(700);
      await shoot(`ask-${size.name}`);
      console.log(size.name, 'column', await page.evaluate(() => [...document.querySelectorAll('.fy-ask-reply .fy-chat-input__column > *, .fy-ask-reply .fy-chat-input__column > .fy-slot > *')].map(e => `${e.className}|${e.getAttribute('data-panel') ?? ''} ${Math.round(e.getBoundingClientRect().height)}`).join(' ; ')));
      console.log(size.name, 'composer', JSON.stringify(await page.locator('.fy-ask-page [data-live-editor]').innerText()));
    }
    expect(true).toBe(true);
  });
