/**
 * THE "SWIPE THE TABLE" LINE UNDER A WIDE TABLE NEVER LIES OVER TEXT, for real: the shipped app on a real daemon, in real Chrome on a phone (390 wide).
 * A message holds a wide table, two headings, a paragraph and a list; the line must stand right under its table
 *   - when the chat first opens, and after later messages arrive under it,
 *   - when the window is made wider and narrower again,
 *   - on an agenda item, when its text changes while it is open (one line above the table each time).
 * Every word is made up.
 */
import { setDefaultTimeout, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld } from './bad-network/world.ts';

setDefaultTimeout(600_000);

const ROWS = Array.from(
  { length: 5 },
  (_, i) =>
    `| Order ${i + 1} | Shelf ${i + 1} | Price ${i + 1} | Buyer ${i + 1} | Packed ${i + 1} | Seeds for the garden bed, in paper bags of ten ${i + 1} | Waits ${i + 1} |`,
).join('\n');
const TABLE = `| Order | Shelf | Price | Buyer | Packed | What is in it | Waits |\n|---|---|---|---|---|---|---|\n${ROWS}`;
const BELOW = [
  '## The garden shop in spring',
  '### 1. The seed shelf',
  'The seed shelf holds the beans and the peas and the herbs, and this is the plan for it, with a few more words so that it runs onto a second line on a phone.',
  '- **The beans go first:** they like warm soil, and the shop keeps them by the door.',
  '- **The herbs stay in the window:** the list is short and it is written on the board.',
  'This is the plan. The shop owner reads it again before the shelf is changed.',
].join('\n\n');
const doc = (above: number): string =>
  `${Array.from({ length: above }, (_, i) => `Note ${i + 1} above the table, written before the table is drawn, with enough words to wrap on a phone screen.`).join('\n\n')}${above > 0 ? '\n\n' : ''}${TABLE}\n\n${BELOW}`;

interface Look {
  readonly lines: number;
  readonly wide: number;
  readonly over: readonly string[];
  readonly gaps: readonly number[];
}

/** How many wide tables there are, how many hint lines, what each line covers, and how far under its table each stands. */
const look = (page: Page): Promise<Look> =>
  page.evaluate(() => {
    const rect = (e: Element): DOMRect => e.getBoundingClientRect();
    const lines = [...document.querySelectorAll('.dh-doc .table-more')];
    const wraps = [...document.querySelectorAll('.dh-doc .table-wrap')] as HTMLElement[];
    const text = [
      ...document.querySelectorAll(
        '.dh-doc p:not(.table-more), .dh-doc li, .dh-doc h1, .dh-doc h2, .dh-doc h3, .dh-doc h4',
      ),
    ];
    const over: string[] = [];
    const gaps: number[] = [];
    for (const line of lines) {
      const l = rect(line);
      const table = line.previousElementSibling;
      if (table !== null) gaps.push(Math.round(l.top - rect(table).bottom));
      for (const t of text) {
        const r = rect(t);
        if (
          r.width > 0 &&
          r.height > 0 &&
          l.left < r.right &&
          l.right > r.left &&
          l.top < r.bottom - 2 &&
          l.bottom > r.top + 2
        )
          over.push(`${t.tagName}:${(t.textContent ?? '').slice(0, 20)}`);
      }
    }
    return { lines: lines.length, wide: wraps.filter(w => w.scrollWidth > w.clientWidth + 2).length, over, gaps };
  });

const expectUnder = async (page: Page, step: string): Promise<void> => {
  const seen = await look(page);
  // one hint line per wide table, covering nothing, within a small gap under its table (the line is in the flow: about 20 px)
  expect({ step, lines: seen.lines, wide: seen.wide }).toEqual({ step, lines: 1, wide: 1 });
  expect({ step, over: seen.over }).toEqual({ step, over: [] });
  expect({ step, farUnder: seen.gaps.filter(gap => gap < 0 || gap > 40) }).toEqual({ step, farUnder: [] });
};

test('the hint line of a wide table stays under its table, in a chat and on an agenda item, at 390', async () => {
  const world = await startWorld({ board: false, daemonBinary: process.env.FY_FACE_FYD ?? '', seed: 11, talk: true });
  try {
    const call = async (method: string, path: string, body?: unknown): Promise<unknown> =>
      JSON.parse((await world.adminCall(method, path, body, TALK_FERRET)).text);
    const topic = (
      (await call('POST', '/v1/topics', {
        topic: { title: 'Garden shop', premise: 'The shop opens in spring.', context: '', tabs: [] },
      })) as {
        id: string;
      }
    ).id;
    const itemOf = (now: string) => ({
      topic,
      title: 'The seed shelf',
      type: 'got-it',
      overview: [{ label: 'You wanted', text: 'A look' }],
      now,
      after: 'Then it is out.',
      tabs: [],
    });
    const item = ((await call('POST', '/v1/agendas', { item: itemOf(doc(0)) })) as { id: string }).id;
    world.talk!.transcript.append([doc(0)]);
    const phone = await world.phone();
    const page = phone.page;
    const target = await world.pairTarget();
    await page.goto(target.url);
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await pageSettled(page, 60_000);
    await page.getByRole('button', { name: 'Connect' }).click();
    const offer = page.locator('[data-first-passkey-offer]');
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });

    await page.goto(chatUrl(world));
    await page.locator('.dh-doc').first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(2500);
    await expectUnder(page, 'chat, first open');
    for (let i = 1; i <= 3; i += 1) {
      world.talk!.transcript.append([`A later answer ${i}, short.`]);
      await page.waitForTimeout(1500);
    }
    await expectUnder(page, 'chat, three later messages');
    for (const width of [900, 390, 600, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(1500);
      await expectUnder(page, `chat, window ${width}`);
    }

    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${item}`);
    await page.locator('.dh-doc').first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(2500);
    await expectUnder(page, 'agenda item, first open');
    for (let n = 1; n <= 3; n += 1) {
      const read = (await call('GET', `/v1/agendas/${item}`)) as { etag: string };
      await call(
        'PUT',
        `/v1/agendas/${item}`,
        { etag: read.etag, stillTrue: ['overview'], item: itemOf(doc(n)) },
        TALK_FERRET,
      );
      await page.waitForTimeout(1500);
      await expectUnder(page, `agenda item, text changed ${n}`);
    }
    for (const width of [900, 390, 600, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(1500);
      await expectUnder(page, `agenda item, window ${width}`);
    }
    await phone.context.close();
  } finally {
    await world.stop();
  }
});
