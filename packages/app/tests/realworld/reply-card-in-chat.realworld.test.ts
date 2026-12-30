/**
 * THE OWNER'S REPLY CARD IN A REAL FERRET CHAT: the real signed app (built by vite, not the bun scene) and a real sandbox daemon, the replies
 * written into the ferret's transcript as the owner's own messages, each made by the writer of it (`deliveryText`, `aboutItemText`) from made-up
 * items. The card is drawn at 320, 390 and 1280 px, light and dark, in these states: a pick with words, words that answer nothing, words about
 * something only a press can allow, nine choices (folded), a long title with a long choice and twenty lines of words, a form, and a burst.
 * The chat's own foot (the time) is measured against the title, for the scene once drew it too large.
 *
 * Set `FY_REPLY_CARD_CHAT_SHOTS_DIR` to keep the pictures (the card's bubble only, small files).
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { aboutItemText, deliveryText, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_REPLY_CARD_CHAT_SHOTS_DIR ?? '';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];

/** The ids a daemon makes of a list of labels (the label's slug cut at 36, `-2` after a collision, `option-N` with no letters): the reader only drops a bracket that is such an id. */
const idsOf = (labels: readonly string[]): string[] => {
  const taken = new Set<string>();
  return labels.map((label, index) => {
    let base = label
      .toLowerCase()
      .normalize('NFKD')
      .replaceAll(/[^a-z0-9]+/gu, '-')
      .replaceAll(/^-+|-+$/gu, '')
      .slice(0, 36);
    if (!/^[a-z]/u.test(base)) base = `option-${index + 1}`;
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    taken.add(id);
    return id;
  });
};
const itemOf = (id: string, title: string, question: string, labels: readonly string[]): ReplyItem => ({
  id,
  title,
  questions: [{ question, choices: labels.map((label, at) => ({ id: idsOf(labels)[at] as string, label })) }],
});
const idOf = (item: ReplyItem, label: string): string =>
  item.questions[0]?.choices.find(choice => choice.label === label)?.id ?? label;
const beds = ['Roses', 'Ferns', 'Both, half a can each', 'Neither'];
const nine = [
  'Roses',
  'Ferns',
  'Tulips',
  'Herbs',
  'The front row',
  'The back row',
  'Both beds',
  'Neither',
  'Ask me later',
];
const longOnes = [
  'Water the ferns first, then the roses, then the tulips',
  'Water everything half a can each and come back later',
  'Leave the garden alone today',
];
const bed = itemOf('A5', 'Which bed first', 'Which bed shall I water first?', beds);
const pick = (item: ReplyItem, label: string, words?: string): string =>
  deliveryText(
    `^${item.id}`,
    item.title,
    { effect: 'choose', choice: idOf(item, label), ...(words === undefined ? {} : { text: words }) },
    'host',
    undefined,
    undefined,
    label,
    item,
  );

/** One message per state, in the order they are drawn. */
const STATES: readonly { readonly name: string; readonly text: string }[] = [
  { name: 'both', text: pick(bed, 'Ferns', 'but only the front row') },
  { name: 'wrote', text: aboutItemText(bed, 'Only the front row, and not before noon.') },
  {
    name: 'nothing',
    text: aboutItemText(
      itemOf('A6', 'Run the watering script', 'May I run the script in the garden folder?', ['Allow', 'Not now']),
      'Yes, but only on the front row.',
      { needsPress: true },
    ),
  },
  {
    name: 'many',
    text: pick(itemOf('A9', 'Which bed first', 'Which bed shall I water first?', nine), 'Herbs', 'the herbs, please'),
  },
  {
    name: 'twenty',
    text: pick(
      itemOf(
        'A10',
        'Which bed of the whole garden shall I water first when the can is only half full',
        'Which bed?',
        longOnes,
      ),
      longOnes[1] as string,
      Array.from({ length: 20 }, (_, at) => `Line ${at + 1}: the front row first, then whatever is driest.`).join('\n'),
    ),
  },
  {
    name: 'form',
    text: deliveryText(
      '^A7',
      'Plan the planting',
      { effect: 'done', values: { bed: 'Ferns', when: 'After the frost' } },
      'host',
      [
        { id: 'bed', type: 'one', label: 'Which bed?', name: 'Bed', options: [{ label: 'Roses' }, { label: 'Ferns' }] },
        {
          id: 'when',
          type: 'one',
          label: 'When shall I start?',
          name: 'When',
          options: [{ label: 'Today' }, { label: 'After the frost' }],
        },
      ] as never,
      undefined,
      undefined,
      {
        id: 'A7',
        title: 'Plan the planting',
        questions: [
          {
            question: 'Which bed?',
            choices: [
              { id: 'Roses', label: 'Roses' },
              { id: 'Ferns', label: 'Ferns' },
            ],
          },
          {
            question: 'When shall I start?',
            choices: [
              { id: 'Today', label: 'Today' },
              { id: 'After the frost', label: 'After the frost' },
            ],
          },
        ],
      },
    ),
  },
  {
    name: 'burst',
    text: [pick(bed, 'Ferns'), pick(itemOf('A8', 'Path colour', 'Which colour?', ['Grey', 'Sand']), 'Grey')].join(
      '\n\n',
    ),
  },
];

beforeAll(async () => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false, daemonBinary: process.env.FY_FACE_FYD ?? '' });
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
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
  // The chat is opened on the plain ferret first: the reply must read before anything of ours is written, so a failure says which half failed.
  await page.goto(chatUrl(world));
  const ready = await page
    .waitForFunction(() => (document.body?.innerText ?? '').includes('Ready.'), null, { timeout: 90_000 })
    .then(() => true)
    .catch(() => false);
  console.log(`READY drawn before the owner's replies: ${ready}`);
  world.talk?.transcript.appendOwner(STATES.map(state => state.text));
  console.log(`OWNER replies written, transcript ${world.talk?.transcript.size()} bytes`);
});

afterAll(async () => {
  await world?.stop();
});

const CELLS = [
  { width: 320, height: 700, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 1280, height: 900, touch: false },
] as const;

describe('the reply card in the real chat', () => {
  for (const cell of CELLS)
    for (const mode of ['light', 'dark'] as const)
      test(`all states at ${cell.width} ${mode}`, async () => {
        await page.setViewportSize({ width: cell.width, height: cell.height });
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: cell.touch });
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: cell.width,
          height: cell.height,
          deviceScaleFactor: cell.touch ? 2 : 1,
          mobile: cell.touch,
        });
        await page.emulateMedia({ colorScheme: mode });
        await page.goto(chatUrl(world));
        await page
          .locator('.fy-agenda-msg')
          .nth(STATES.length - 1)
          .waitFor({ timeout: 60_000 })
          .catch(async error => {
            const seen = await page.evaluate(() => ({
              user: document.querySelectorAll('.fy-message-user').length,
              cards: document.querySelectorAll('.fy-agenda-msg').length,
              kinds: [...document.querySelectorAll('[data-transcript-kind]')]
                .map(each => each.getAttribute('data-transcript-kind'))
                .join(','),
              text: document.body.innerText.slice(0, 600),
            }));
            throw new Error(`no card: ${JSON.stringify(seen)} (${String(error).slice(0, 80)})`);
          });
        await page.waitForTimeout(2_000);
        const bubbles = page.locator('.fy-message-user:has(> .fy-agenda-msg)');
        expect(await bubbles.count()).toBe(STATES.length);
        for (const [at, state] of STATES.entries()) {
          const bubble = bubbles.nth(at);
          await bubble.scrollIntoViewIfNeeded();
          const read = await bubble.evaluate(node => {
            const size = (selector: string): number | undefined => {
              const found = node.querySelector(selector);
              return found === null ? undefined : Number.parseFloat(getComputedStyle(found).fontSize);
            };
            const top = (selector: string): number | undefined =>
              node.querySelector(selector)?.getBoundingClientRect().top;
            const card = node.querySelector('.fy-agenda-msg') as HTMLElement;
            return {
              title: size('.fy-agenda-msg-title'),
              time: size('.fy-receipt time'),
              words: size('.fy-agenda-msg-text'),
              question: size('.fy-agenda-msg-question'),
              titleTop: top('.fy-agenda-msg-title'),
              timeTop: top('.fy-receipt time'),
              chipTop: top('.fy-agenda-msg-chip'),
              over: card.scrollWidth > card.clientWidth + 1,
              right: card.getBoundingClientRect().right,
              view: window.innerWidth,
              font: getComputedStyle(card).fontFamily.slice(0, 40),
            };
          });
          console.log(`READ ${state.name} ${cell.width} ${mode} ${JSON.stringify(read)}`);
          expect(read.over, `${state.name}: nothing runs out of the card`).toBe(false);
          expect(read.right, `${state.name}: the card stays on the screen`).toBeLessThanOrEqual(read.view);
          if (read.time !== undefined && read.title !== undefined)
            expect(read.time, `${state.name}: the time is no larger than the title`).toBeLessThanOrEqual(read.title);
          if (shots !== '') await bubble.screenshot({ path: `${shots}/chat-${state.name}-${cell.width}-${mode}.png` });
        }
      });
});

/** The reasons a send on its way can show beside its time; each is put into the real foot of the real page, and the card must keep its width. */
const REASONS = [
  'waiting for connection · Queued on this phone',
  'not sent: the machine refused the words',
  'queued: it reads this when its turn ends',
  'not sure it arrived',
] as const;

describe('a reason beside the time never squeezes the card', () => {
  for (const width of [320, 390])
    test(`at ${width}: each reason leaves the card at least two thirds of the bubble, a long pick and a long title among them`, async () => {
      await page.setViewportSize({ width, height: 844 });
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true });
      await page.goto(chatUrl(world));
      await page
        .locator('.fy-agenda-msg')
        .nth(STATES.length - 1)
        .waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2_000);
      const bubbles = page.locator('.fy-message-user:has(> .fy-agenda-msg)');
      for (const at of [0, 4]) {
        const bubble = bubbles.nth(at);
        await bubble.scrollIntoViewIfNeeded();
        for (const [index, reason] of REASONS.entries()) {
          await bubble.evaluate((node, text) => {
            const line = node.querySelector('.fy-receipt-line') as HTMLElement;
            const chip = document.createElement('span');
            chip.className = 'fy-receipt-chip';
            chip.setAttribute('data-send-chip', 'queued');
            chip.setAttribute('data-test-reason', '');
            chip.textContent = text;
            line.prepend(chip);
          }, reason);
          const read = await bubble.evaluate(node => {
            const line = node.querySelector('.fy-receipt-line') as HTMLElement;
            const card = (node.querySelector('.fy-agenda-msg') as HTMLElement).getBoundingClientRect();
            const box = node.getBoundingClientRect();
            return {
              card: card.width,
              box: box.width,
              footTop: line.getBoundingClientRect().top,
              cardBottom: card.bottom,
            };
          });
          console.log(`WIDTH ${width} state ${STATES[at]?.name} "${reason}" ${JSON.stringify(read)}`);
          if (shots !== '' && index < 2)
            await bubble.screenshot({ path: `${shots}/chat-reason-${STATES[at]?.name}-${index}-${width}.png` });
          await bubble.evaluate(node => node.querySelector('[data-test-reason]')?.remove());
          expect(
            read.card / read.box,
            `${STATES[at]?.name}: "${reason}" leaves the card its width`,
          ).toBeGreaterThanOrEqual(0.66);
          expect(read.footTop, 'the foot with a reason stands under the card').toBeGreaterThanOrEqual(
            read.cardBottom - 1,
          );
        }
      }
    });
});
