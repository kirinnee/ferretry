/**
 * A LARGE DESIGN, FOR REAL: a design of forty pages and twenty pictures on the real daemon, read on a phone and on a wide window over the relay
 * (`bad-network/world.ts` starts all of it on this machine).
 *
 * - from the press to the first page on screen, and until the last page can be searched: the two numbers are printed;
 * - the search finds the word that stands only on the last page;
 * - two windows press Approve on one version: one yes counts, the other window says how it stands;
 * - a page read to its end on the phone counts as read on the other window;
 * - in its agenda item the answers stand once, at the foot of the pages, in sight while they are read.
 * - an item shows by itself what its task has to read; the spec is approved in the item that asks for it, and only read in another one;
 * - a comment on marked words goes to the ferret, is answered and written back to; two windows that write to one comment lose no words.
 *
 * Every word is made up. With FY_DESIGN_REAL_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const PAGES = 40;
const PICTURES = 20;
const shots = process.env.FY_DESIGN_REAL_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[design] ${line}\n`);
const shaOf = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** A picture of noise, so nothing on the way can make it small: 160 by 120, about 58 KB. */
const picture = (): Uint8Array => {
  const [width, height] = [160, 120];
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(
    Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), randomBytes(width * 3)])),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', new Uint8Array()),
  ]);
};
/** A bed as shapes, with one line of words the picture does not show. */
const PLAN = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140">',
  '  <desc>The bed stands north to south.</desc>',
  '  <rect x="8" y="24" width="304" height="100" rx="14" fill="#8a5a3c"/>',
  ...[52, 124, 196, 268].map(x => `  <circle cx="${x}" cy="74" r="22" fill="#4f8a4b"/>`),
  '</svg>',
].join('\n');
const DRAWING = [
  '```state title="When to water"',
  '[start] -> dry',
  'dry -> wet "before sunrise"',
  'wet -> dry "a day of sun"',
  '```',
];
/** Text side by side: a part that begins with words up to its edge. */
const BESIDE = [
  ':::columns',
  'The left side tells of the bed in words that go on to the end of their line, so that one stands in the corner.',
  '',
  '---',
  '',
  'The right side is short.',
  ':::',
];
const texts = Array.from({ length: PAGES }, (_, index) => {
  const number = index + 1;
  return [
    `# Bed ${number}`,
    '',
    ...(number === 1 ? ['![The plan of the bed](pictures/plan.svg)', '', ...DRAWING, ''] : []),
    ...(number === 30 ? [...BESIDE, ''] : []),
    // Both with a heading in their middle; the second has what is drawn of a sentence, of a wish for the headings, and of a box for one reader.
    ...(number === 29 || number === 31 ? ['Words above.', '', '## Under them', ''] : []),
    ...(number === 31
      ? [
          '::toc{depth=2}',
          '',
          'The bed has the area $A = \\pi r^2$, and the tap ran :spark[3,5,2,8] litres in all of this week.',
          '',
          ':::llm',
          'Also dig the leek.',
          ':::',
          '',
        ]
      : []),
    ...(number > 1 && number <= PICTURES ? [`![Bed ${number}](pictures/bed-${number}.png)`, ''] : []),
    ...Array.from(
      { length: 30 },
      (_each, line) => `Line ${line + 1} of bed ${number}: it is watered before sunrise.\n`,
    ),
    number === PAGES ? 'Only this bed has a lantern.' : `Next is [bed ${number + 1}](bed-${number + 1}.md).`,
  ].join('\n');
});

let world: World;
let task = '';
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  return JSON.parse(answer.text);
};

const send = async (pages: readonly string[], pictures: readonly Uint8Array[]): Promise<void> => {
  const at = `/v1/board/tasks/${task}/design`;
  for (const text of pages) await call('PUT', `${at}/parts/${shaOf(text)}`, { kind: 'page', text });
  for (const bytes of [...pictures, Buffer.from(PLAN)])
    await call('PUT', `${at}/parts/${shaOf(bytes)}`, {
      kind: 'picture',
      base64: Buffer.from(bytes).toString('base64'),
    });
  const handed = (await call('PUT', at, {
    content: {
      pages: pages.map((text, index) => ({
        id: `bed-${index + 1}`,
        title: `Bed ${index + 1}`,
        group: `Row ${Math.floor(index / 8) + 1}`,
        sha: shaOf(text),
        bytes: Buffer.byteLength(text),
      })),
      pictures: [
        ...pictures.map((bytes, index) => ({
          // The first page has the plan, the others one of these each: a picture no page shows would be refused.
          path: `pictures/bed-${index + 2}.png`,
          sha: shaOf(bytes),
          bytes: bytes.byteLength,
          type: 'png',
        })),
        { path: 'pictures/plan.svg', sha: shaOf(PLAN), bytes: Buffer.byteLength(PLAN), type: 'svg' },
      ],
    },
  })) as { design: { state: string; version: number; pages: unknown[] }; next?: string };
  say(`handed over: version ${handed.design.version}, ${handed.design.pages.length} pages, ${handed.design.state}`);
  say(handed.next ?? 'nothing to do next');
  expect(handed.design.state).toBe('waits');
};

/** One more window of the owner's, paired with the machine. */
const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page
    .waitForFunction(
      () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
      null,
      { timeout: 90_000 },
    )
    .catch(async (error: unknown) => {
      // What stands on the screen, by its headings and alerts only: never the address or the code.
      say(
        `pairing is stuck: ${(await page.locator('h1, h2, [role="alert"], [role="status"]').allInnerTexts()).join(' | ')}`,
      );
      await shot(page, 'pairing-stuck');
      throw error;
    });
  // The offer goes away by itself when the page moves on first.
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  windows.push({ context, page });
  return page;
};
const taskUrl = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/task/${task}`;
const shot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  // The notice that names the machine is waved off, so no picture holds it.
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible()) {
    await notice.locator('button').first().click();
    await notice.waitFor({ state: 'detached' });
  }
  await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 72 });
};

/** What the ferret says of a large task of low risk. */
const triaged = (kind: 'find-out' | 'make') => ({
  kind,
  size: 'large',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: kind === 'make',
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
});

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  // With a runtime (`talk`): a machine just paired that nobody set up takes every opened page but a task's to its setup.
  world = await startWorld({ seed: 27, relay: true, talk: true, board: false });
  const made = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Water the garden',
    assignee: LEAD_FERRET,
    ask: { text: 'How shall the garden be watered?', source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  task = (made.task ?? made.card)?.id ?? '';
  expect(task).toMatch(/^[A-Z][0-9]+$/u);
  // What nobody knows yet is a Discovery first: its design stands there, and it goes to work at once.
  await call('POST', `/v1/board/tasks/${task}/triage`, { triage: triaged('find-out') });
  await send(
    texts,
    Array.from({ length: PICTURES - 1 }, () => picture()),
  );
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test('forty pages and twenty pictures: the first page is there at once, the last one soon, and the search finds it', async () => {
  const page = await paired(390);
  await page.goto(taskUrl());
  const tab = page.getByRole('tab', { name: 'Design' });
  await tab.waitFor({ timeout: 90_000 });
  // A task in Discovery opens on its design by itself: from another tab the press is a real one, and the pages are read anew.
  await page.getByRole('tab', { name: 'History' }).click();
  await page.locator('[data-doc-page]').waitFor({ state: 'detached' });
  world.resetCounters();
  const pressed = performance.now();
  await tab.click();
  await page
    .locator('[data-doc-page="bed-1"]')
    .getByText('Line 1 of bed 1: it is watered before sunrise.')
    .waitFor({ timeout: 60_000 })
    .catch(async (error: unknown) => {
      say(`no first page: ${(await page.locator('main').innerText()).slice(0, 600)}`);
      await shot(page, 'no-first-page');
      throw error;
    });
  // The numbers are said to be over the relay, so it has to carry this window.
  expect(world.relay?.open().client).toBeGreaterThan(0);
  say(`press to the first page: ${Math.round(performance.now() - pressed)} ms`);
  await shot(page, 'first-390');
  // All of the page stands there as a page, with its link to the next one, and only then the yes takes a press.
  await page.getByRole('button', { name: 'Approve version 1' }).and(page.locator(':enabled')).waitFor();
  expect(
    await page.locator('[data-shown-whole]').evaluateAll(all => all.map(each => each.getAttribute('data-shown-whole'))),
  ).not.toContain('code');
  // The diagram is drawn, the picture is a picture, and what neither shows is read under them.
  await shot(page, 'drawn-390');
  // A diagram is drawn when it comes near the screen, so the reader goes there.
  await page.locator('[data-page-drawing]').evaluate(each => each.scrollIntoView({ block: 'center' }));
  await page.locator('[data-page-drawing] .scn svg').first().waitFor({ timeout: 60_000 });
  const drawnWidths = await page
    .locator('[data-page-picture] img')
    .evaluateAll(all => all.map(each => (each as HTMLImageElement).naturalWidth));
  expect(drawnWidths).toEqual([320]);
  // What a drawing was made of is a press away, and no yes waits for it.
  // Its sign is small on a phone too, and a finger has its 44 px around it.
  const sign = page.locator('[data-page-drawing] button.fy-page-source__sign');
  const seen = (await sign.boundingBox()) ?? { width: 0, height: 0 };
  expect([seen.width, seen.height]).toEqual([24, 24]);
  const near = await sign.evaluate(each => {
    const { left, top } = each.getBoundingClientRect();
    return [-9, 33].map(off => each.contains(document.elementFromPoint(left + 12, top + off)));
  });
  expect(near).toEqual([true, true]);
  await sign.click();
  expect(await page.locator('[data-page-drawing] [data-source="asked"]').innerText()).toContain('a day of sun');
  // A picture whose file may hold words nobody sees says so, and the line opens them.
  const plan = page.locator('[data-page-picture="pictures/plan.svg"]');
  expect(await plan.innerText()).not.toContain('The bed stands north to south.');
  await plan.getByRole('button', { name: 'This picture may hold words it does not show.' }).click();
  expect(await plan.locator('[data-source="asked"]').innerText()).toContain('The bed stands north to south.');
  // No line of a source runs out of its box.
  const tooWide = await page
    .locator('.fy-page-source :is(pre, code)')
    .evaluateAll(all => all.filter(each => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0).length);
  expect(tooWide).toBe(0);
  await page.locator('[data-page-drawing]').evaluate(each => each.scrollIntoView({ block: 'start' }));
  await shot(page, 'drawing-390');
  expect(await page.locator('[data-doc-page="bed-1"] a.fy-page-link', { hasText: 'bed 2' }).count()).toBe(1);
  // In the middle of the page: how much was read, the next page and the yes are still in sight.
  const foot = page.locator('[data-foot] .fy-work-doc__actions');
  await page
    .locator('[data-doc-page="bed-1"]')
    .getByText('Line 9 of bed 1: it is watered before sunrise.')
    .evaluate(line => line.scrollIntoView({ block: 'center' }));
  for (const name of ['You have read 0 of 40 pages.', 'Next page: Bed 2', 'Approve version 1']) {
    const box = await foot.getByRole('button', { name }).boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0), `${name} is in sight`).toBeLessThanOrEqual(
      page.viewportSize()?.height ?? 0,
    );
  }
  // Nothing of the text shows under it.
  const { y = 0, height = 0 } = (await foot.boundingBox()) ?? {};
  expect(Math.abs(y + height - (page.viewportSize()?.height ?? 0)), 'the foot ends where the window does').toBeLessThan(
    2,
  );
  await shot(page, 'middle-390');
  await page.getByRole('button', { name: 'All pages' }).click();
  await page.locator('[role="dialog"] input').fill('lantern');
  await page.locator('[role="dialog"] .fy-doc-hit').first().waitFor({ timeout: 120_000 });
  say(`press to a hit on the last page: ${Math.round(performance.now() - pressed)} ms`);
  await page.locator('[role="dialog"] .fy-doc-hit').first().click();
  await page.locator('[data-doc-page="bed-40"]').getByText('Only this bed has a lantern.').waitFor();
  await shot(page, 'found-390');
});

test('the sign of a source lies over no word of a text side by side', async () => {
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('no phone');
  await phone.goto(`${taskUrl()}?tab=design&page=bed-30`);
  const beside = phone.locator('[data-doc-page="bed-30"] [data-page-drawing]');
  await beside.locator('.columns').waitFor({ timeout: 90_000 });
  const under = await beside.evaluate(part => {
    const sign = part.querySelector('.fy-page-source__sign')?.getBoundingClientRect();
    const words = part.querySelector('.columns p');
    if (sign === undefined || words === null) throw new Error('no sign or no words');
    const range = document.createRange();
    range.selectNodeContents(words);
    return [...range.getClientRects()].filter(line => line.top < sign.bottom && line.bottom > sign.top).length;
  });
  await shot(phone, 'beside-390');
  expect(under).toBe(0);
});

test('a sentence with a formula, a list of headings and what is for an agent are drawn, and the sign of a source lies over no word', async () => {
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('no phone');
  await phone.goto(`${taskUrl()}?tab=design&page=bed-31`);
  const text = phone.locator('[data-doc-page="bed-31"]');
  await text.locator('.fy-page-sentence .katex').first().waitFor({ timeout: 90_000 });
  await phone.getByRole('button', { name: 'Approve version 1' }).and(phone.locator(':enabled')).waitFor();
  await shot(phone, 'sentence-390');
  expect(await text.locator('[data-page-for="llm"]').innerText()).toContain('For an agent only');
  expect(await text.locator('[data-page-drawing] li').allInnerTexts()).toContain('Under them');
  expect(await text.locator('.fy-page-sentence .spark').count()).toBe(1);
  const under = await text.locator('.fy-page-sentence').evaluate(part => {
    const sign = part.querySelector('.fy-page-source__sign')?.getBoundingClientRect();
    const words = part.querySelector('p');
    if (sign === undefined || words === null) throw new Error('no sign or no words');
    const range = document.createRange();
    range.selectNodeContents(words);
    return [...range.getClientRects()].filter(
      line => line.top < sign.bottom && line.bottom > sign.top && line.right > sign.left && line.left < sign.right,
    ).length;
  });
  expect(under).toBe(0);
});

test('a page drawn piece by piece has the room between its lines that it has as one', async () => {
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('no phone');
  const standing = async (bed: number, lose: boolean) => {
    await phone.goto(`${taskUrl()}?tab=design&page=bed-${String(bed)}`);
    const text = phone.locator(`[data-doc-page="bed-${String(bed)}"]`);
    await text.getByText(`Line 30 of bed ${String(bed)}:`).waitFor({ timeout: 90_000 });
    const yes = phone.getByRole('button', { name: 'Approve version 1' }).and(phone.locator(':enabled'));
    await yes.waitFor();
    if (lose) {
      // A line loses its words: the page is taken apart, and each piece is drawn anew.
      await text.getByText(`Line 30 of bed ${String(bed)}:`).evaluate(line => {
        for (const each of line.childNodes) each.nodeValue = '';
      });
      await text.locator('[data-shown-whole="pieces"]').waitFor();
      await yes.waitFor();
    }
    await shot(phone, `pieces-${lose ? 'apart' : 'one'}`);
    return text.evaluate(
      (page, name) => {
        const place = (words: string): DOMRect => {
          const all = [...page.querySelectorAll('p, h2')];
          // A heading begins with the sign of its own link.
          const one = all.find(each => each.textContent?.replace(/^#/u, '').startsWith(words) === true);
          if (one === undefined) throw new Error(`no "${words}"`);
          return one.getBoundingClientRect();
        };
        return {
          code: [...page.querySelectorAll('[data-shown-whole="code"]')].map(each => each.textContent),
          overTheHeading: place('Under them').top - place('Words above').bottom,
          betweenTwoLines: place(`Line 2 of ${name}`).top - place(`Line 1 of ${name}`).bottom,
        };
      },
      `bed ${String(bed)}`,
    );
  };
  const whole = await standing(29, false);
  const pieces = await standing(29, true);
  say(`drawn whole: ${JSON.stringify(whole)}, piece by piece: ${JSON.stringify(pieces)}`);
  expect(whole.code).toEqual([]);
  expect(pieces.code).toEqual([]);
  expect(Math.abs(pieces.betweenTwoLines - whole.betweenTwoLines)).toBeLessThan(3);
  expect(Math.abs(pieces.overTheHeading - whole.overTheHeading)).toBeLessThan(6);
});

test('two quick taps on Next page before the last page approve nothing', async () => {
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('no phone');
  const approve = phone.getByRole('button', { name: 'Approve version 1' });
  const middle = async (): Promise<{ readonly x: number; readonly y: number }> => {
    const box = await phone.locator('.fy-work-doc__next').boundingBox();
    if (box === null) throw new Error('no Next page');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  for (const between of [40, 120, 300, 500]) {
    await phone.goto(`${taskUrl()}?tab=design&page=bed-39`);
    await phone.locator('[data-doc-page="bed-39"]').waitFor({ timeout: 90_000 });
    await approve.and(phone.locator(':enabled')).waitFor({ timeout: 90_000 });
    const before = await approve.boundingBox();
    const { x, y } = await middle();
    await phone.mouse.click(x, y);
    await phone.locator('[data-doc-page="bed-40"]').waitFor();
    await sleep(between);
    await phone.mouse.click(x, y);
    expect(await approve.boundingBox(), 'Approve stays where it was').toEqual(before);
    // It can be pressed again a moment later, and nobody pressed it.
    await approve.and(phone.locator(':enabled')).waitFor();
    expect(await phone.locator('[data-design="waits"]').count()).toBe(1);
  }
  await shot(phone, 'last-390');
  const { design } = (await call('GET', `/v1/board/tasks/${task}/design`)) as { design: { state: string } };
  expect(design.state).toBe('waits');
});

test('what was read on the phone is read on the computer', async () => {
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('no phone');
  await phone.locator('[data-doc-page="bed-40"]').getByText('Only this bed has a lantern.').scrollIntoViewIfNeeded();
  const read = async (): Promise<readonly { readonly page: string }[]> =>
    ((await call('GET', `/v1/board/tasks/${task}/design`)) as { design: { reads: { page: string }[] } }).design.reads;
  for (let wait = 0; wait < 30 && (await read()).length === 0; wait += 1) await sleep(500);
  expect((await read()).map(each => each.page)).toEqual(['bed-40']);
  const desk = await paired(1280);
  await desk.goto(`${taskUrl()}?tab=design`);
  const list = desk.locator('nav.fy-work-doc__pages');
  await list.getByRole('button', { name: /^Bed 40/u }).waitFor({ timeout: 90_000 });
  // Nothing of a first version is called new; the count says how much of it was read.
  expect(await list.innerText()).not.toContain('new');
  await desk.getByRole('button', { name: 'You have read 1 of 40 pages.' }).waitFor();
  await shot(desk, 'list-1280');
});

/**
 * The address of the question for the yes. It is in no list while no item of its ferret shows it: its own page is where an item that has no button for it leads
 * ("waits for your yes in ^A3"), so it is looked for by its number.
 */
const itemAddress = async (title = 'Approve the design: Water the garden'): Promise<string> => {
  const item = async (): Promise<string | undefined> => {
    for (let number = 60; number > 0; number -= 1) {
      const read = await world.adminCall('GET', `/v1/agendas/A${number}`);
      if (read.status !== 200) continue;
      const { state, agenda } = JSON.parse(read.text) as { state?: string; agenda?: { title?: string } };
      if (state === 'open' && agenda?.title === title) return `A${number}`;
    }
    return undefined;
  };
  for (let wait = 0; wait < 40 && (await item()) === undefined; wait += 1) await sleep(500);
  const id = (await item()) ?? '';
  expect(id).toMatch(/^A[0-9]+$/u);
  return `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${LEAD_FERRET}/${id}`;
};

/** With comments beside the text there is no room for the list of pages at 1280: it is behind its button, and opens from there. */
const listBehindButton = async (page: Page, what: string): Promise<void> => {
  await page.locator('.fy-work-doc[data-comments]').waitFor();
  expect(await page.locator('nav.fy-work-doc__pages').isVisible(), `the text keeps its width, ${what}`).toBe(false);
  // By its role: the list that has no room is no box to a reader.
  const search = page.getByRole('textbox', { name: 'Search in these pages' });
  expect(await search.count()).toBe(0);
  await page.locator('.fy-work-doc__menu').click();
  await search.waitFor();
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'detached' });
};

/** In a wider window an item has room for all three: the list stands at the left of the text, and nothing lies over its search box. */
const listAtLeft = async (page: Page, what: string): Promise<void> => {
  const was = page.viewportSize() ?? { width: 1280, height: 844 };
  await page.setViewportSize({ width: 1700, height: was.height });
  const list = page.locator('nav.fy-work-doc__pages');
  await list.waitFor();
  const [names, text] = [await list.boundingBox(), await page.locator('.fy-work-doc__main').boundingBox()];
  expect((names?.x ?? 9_999) + (names?.width ?? 0), `the list is at the left, ${what}`).toBeLessThanOrEqual(
    text?.x ?? 0,
  );
  const free = await list.locator('input').evaluate(box => {
    const { x, y, width, height } = box.getBoundingClientRect();
    return box.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  expect(free, `its search box is free, ${what}`).toBe(true);
  await page.setViewportSize(was);
};

test('a finger on a tab of a just opened item never lands beside it: what is heard of later stands behind', async () => {
  const itemUrl = await itemAddress();
  const page = windows.at(-1)?.page;
  if (page === undefined) throw new Error('no window');
  const tab = (name: string) => page.locator('[data-item-tab]').filter({ hasText: name });
  for (let n = 1; n <= 20; n += 1) {
    await page.goto('about:blank');
    await page.goto(itemUrl);
    await tab('Design').waitFor({ timeout: 90_000 });
    const box = await tab('Design').boundingBox();
    await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2);
    await page.mouse.down();
    await tab('Discovery').waitFor({ timeout: 90_000 });
    await page.mouse.up();
    await tab('Design').and(page.locator('[aria-selected="true"]')).waitFor({ timeout: 5_000 });
    // "Now" is a hair narrower when it is no longer the open one.
    const moved = Math.abs(((await tab('Design').boundingBox())?.x ?? -999) - (box?.x ?? 0));
    expect(moved, `opening ${n}: the tab stands where it stood`).toBeLessThan(3);
  }
});

test('in its item the answers stay in sight while the pages are read', async () => {
  const itemUrl = await itemAddress();
  for (const { page } of windows) {
    const width = page.viewportSize()?.width ?? 0;
    await page.goto(itemUrl);
    const answers = page.locator('.fy-ask-foot [data-answer="approve"], .fy-ask-reply [data-answer="approve"]');
    await answers.waitFor({ timeout: 90_000 }).catch(async (error: unknown) => {
      await shot(page, `no-item-${width}`);
      throw error;
    });
    // What the task has to read stands in the item by itself; it opens on "Now", and Approve can be pressed there.
    const tabs = page.locator('[data-item-tab]');
    await tabs.filter({ hasText: 'Discovery' }).waitFor({ timeout: 90_000 });
    expect((await tabs.allInnerTexts()).slice(0, 3)).toEqual(['Now', 'Design', 'Discovery']);
    expect(await tabs.nth(0).getAttribute('aria-selected')).toBe('true');
    await answers.and(page.locator(':enabled')).waitFor({ timeout: 15_000 });
    await tabs.nth(1).click();
    await tabs.nth(1).and(page.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
    await tabs.nth(1).evaluate(tab => tab.scrollIntoView({ block: 'center' }));
    expect(await tabs.nth(1).isVisible(), 'the tabs are on the screen').toBe(true);
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await shot(page, `item-tabs-${width}-${colorScheme}`);
    }
    // One row over the design: its version, and at the end the two icons, each free to press.
    // Read at one moment: a page that is still scrolling stands elsewhere at the next question.
    const middles = await page.evaluate(
      wanted =>
        wanted.map(what => {
          const box = document.querySelector(what)?.getBoundingClientRect();
          return box === undefined ? -999 : box.y + box.height / 2;
        }),
      ['.fy-work-doc__head .kt-badge', '[data-open-task]', '[data-item-full]'],
    );
    for (const [at, icon] of ['[data-open-task]', '[data-item-full]'].entries()) {
      const apart = Math.abs((middles[at + 1] ?? 0) - (middles[0] ?? 0));
      expect(apart, `${icon} in the row of the version at ${width}`).toBeLessThan(8);
      expect(await page.locator(icon).innerText(), `${icon} is an icon`).toBe('');
      const pressable = await page.locator(icon).evaluate(button => {
        const { x, y, width: wide, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + wide / 2, y + height / 2));
      });
      expect(pressable, `${icon} takes a press at ${width}`).toBe(true);
    }
    const approve = page.locator('[data-answer="approve"]');
    expect(await approve.count(), 'Approve stands once').toBe(1);
    await approve.and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
    /** Nothing lies over it: what is at its middle is the button itself. */
    const free = async (what: string, button = approve): Promise<void> => {
      const box = await button.boundingBox();
      expect((box?.y ?? 9_999) + (box?.height ?? 0), `in sight at ${width}, ${what}`).toBeLessThanOrEqual(
        page.viewportSize()?.height ?? 0,
      );
      const over = await button.evaluate(button => {
        const { x, y, width: wide, height } = button.getBoundingClientRect();
        const top = document.elementFromPoint(x + wide / 2, y + height / 2);
        if (button.contains(top)) return 'nothing';
        const names = (each: Element | null): string =>
          each === null ? '' : `${each.outerHTML.slice(0, 160)} IN ${names(each.parentElement).slice(0, 400)}`;
        return `${Math.round(x)},${Math.round(y)} ${Math.round(wide)}x${Math.round(height)}: ${names(top)}`;
      });
      if (over !== 'nothing') await shot(page, `covered-${width}`);
      expect(over, `over it at ${width}, ${what}`).toBe('nothing');
    };
    if (width > 1000) {
      const left = async (what: string): Promise<number> => (await page.locator(what).first().boundingBox())?.x ?? -1;
      const [list, text] = [await left('.fy-work-doc__pages'), await left('.fy-work-doc__main')];
      expect(list, 'the list of pages stands at the left of the text').toBeLessThan(text);
    }
    for (const line of [6, 18, 30]) {
      await page
        .locator('[data-doc-page="bed-1"]')
        .getByText(`Line ${line} of bed 1: it is watered before sunrise.`)
        .evaluate(each => each.scrollIntoView({ block: 'center' }));
      await free(`Approve, line ${line}`);
      // The head of the item stays whole and can be pressed; what sticks in the document stands right under it, and is not gone.
      await free(`the X, line ${line}`, page.locator('[data-ask-close]'));
      const head = await page.locator('.fy-ask-head').boundingBox();
      const stuck = page.locator(width > 1000 ? '.fy-work-doc__pages' : '.fy-work-doc__bar');
      const held = await stuck.boundingBox();
      const gap = (held?.y ?? -99) - ((head?.y ?? 0) + (head?.height ?? 0));
      const seen = await page.locator('.fy-ask-sheet').evaluate(sheet => sheet.clientHeight);
      expect(held?.height ?? 9_999, `never taller than what is seen of the item at ${width}`).toBeLessThanOrEqual(seen);
      // Where the text ends the list ends with it.
      const text = await page.locator('.fy-work-doc__main').boundingBox();
      const ended = (held?.y ?? 0) + (held?.height ?? 0) - ((text?.y ?? 9_999) + (text?.height ?? 0));
      expect(gap, `right under the head at ${width}, line ${line}`).toBeLessThan(24);
      if (!(width > 1000 && Math.abs(ended) <= 1)) {
        expect(gap, `under the head at ${width}, line ${line}`).toBeGreaterThanOrEqual(-1);
        await free(`its first button, line ${line}`, stuck.locator('button, input').first());
      }
      if (line === 18) await shot(page, `item-${width}`);
    }
    // What a press asks for stands over the answers, and they stay in sight with it. Words for the ferret go in the ONE message box under
    // the item (there is no box of its own in the note any more): the note says that box answers Change now, and the box is on the screen.
    await page.locator('[data-answer="change"]').click();
    await page.locator('[data-ask-wanted="change"]').waitFor();
    const box = page.locator('.fy-live-editor').filter({ visible: true }).last();
    await box.waitFor();
    const placed = await box.boundingBox();
    expect((placed?.y ?? 9_999) + (placed?.height ?? 0), `the message box is in sight at ${width}`).toBeLessThanOrEqual(
      page.viewportSize()?.height ?? 0,
    );
    await free('Approve, with words to write');
    await shot(page, `item-change-${width}`);
  }
});

test('a comment stands at its words, is sent and answered, and a second window wipes nothing out', async () => {
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  type Kept = { state: string; quote?: string; says: { by: string; words: string; sent: boolean }[] };
  const kept = async (): Promise<readonly Kept[]> =>
    ((await call('GET', `/v1/board/tasks/${task}/design/comments`)) as { comments: Kept[] }).comments;
  const at = `${taskUrl()}?tab=design&page=bed-2`;
  await phone.goto(at);
  // In the text itself: the comment beside it quotes the same words.
  const line = phone.locator('[data-shown-whole]').getByText('Line 3 of bed 2: it is watered before sunrise.');
  await line.waitFor({ timeout: 90_000 });
  // The page and its picture stand there: nothing is drawn anew under the marks.
  await phone.getByRole('button', { name: 'Approve version 1' }).and(phone.locator(':enabled')).waitFor();
  await line.evaluate(each => window.getSelection()?.selectAllChildren(each));
  await phone.locator('[data-comment-add]').click();
  expect(await phone.locator('.fy-doc-comment__quote').first().innerText()).toBe(
    'Line 3 of bed 2: it is watered before sunrise.',
  );
  const box = (page: Page) => page.locator('.fy-doc-comment__box textarea');
  const done = (page: Page, name: string) => page.locator('.fy-doc-comment__box').getByRole('button', { name });
  await box(phone).fill('Why before sunrise?');
  await done(phone, 'Keep').click();
  await phone.locator('[data-comment-mark="1"]').waitFor();
  const middle = async (what: ReturnType<Page['locator']>): Promise<number> => {
    const { y = 0, height = 0 } = (await what.boundingBox()) ?? {};
    return y + height / 2;
  };
  expect(
    Math.abs((await middle(phone.locator('[data-comment-mark="1"]'))) - (await middle(line))),
    'it stands at the line',
  ).toBeLessThan(24);
  await shot(phone, 'comment-390');
  await phone.locator('[data-comments-send]').click();
  await phone.locator('[data-comments-send]').waitFor({ state: 'detached' });
  expect(await kept()).toMatchObject([
    {
      state: 'open',
      quote: 'Line 3 of bed 2: it is watered before sunrise.',
      says: [{ by: 'owner', words: 'Why before sunrise?', sent: true }],
    },
  ]);
  const answered = await world.adminCall(
    'POST',
    `/v1/board/tasks/${task}/design/comments/1/say`,
    { words: 'Less water is lost to the sun.' },
    LEAD_FERRET,
  );
  expect(answered.status, answered.text.slice(0, 200)).toBe(200);
  expect((await kept())[0]?.says.map(each => each.by)).toEqual(['owner', 'ferret']);
  // Both windows show the answer. The computer begins to write, and meanwhile the phone writes and keeps its words.
  for (const page of [phone, desk]) {
    await page.goto(at);
    await page.locator('[data-comment-mark="1"]').click({ timeout: 90_000 });
  }
  const beside = desk.locator('.fy-doc-comments [data-comment="1"]');
  await beside.getByText('Less water is lost to the sun.').waitFor();
  await beside.getByRole('button', { name: 'Write back' }).click();
  await box(desk).fill('Good.');
  await phone.getByRole('dialog').getByRole('button', { name: 'Write back' }).click();
  await box(phone).fill('And what of the evening, when the sun is gone?');
  await done(phone, 'Write back').click();
  await box(phone).waitFor({ state: 'detached' });
  await done(desk, 'Write back').click();
  await desk.locator('[data-comment-other]').waitFor();
  expect(await box(desk).inputValue()).toBe('Good.');
  expect(await beside.innerText()).toContain('And what of the evening, when the sun is gone?');
  expect((await kept())[0]?.says.at(-1)?.words).toBe('And what of the evening, when the sun is gone?');
  await shot(desk, 'comment-other-1280');
  // Only now, with both texts in sight, a second press puts the one in the place of the other.
  await done(desk, 'Keep').click();
  await box(desk).waitFor({ state: 'detached' });
  expect((await kept())[0]?.says.at(-1)).toMatchObject({ words: 'Good.', sent: false });
  // The phone still shows its own words: it takes nothing away that it does not show, and shows what waits there now.
  await phone.getByRole('dialog').getByRole('button', { name: 'Take away' }).click();
  await phone.getByRole('dialog').getByText('Good.').waitFor();
  expect((await kept())[0]?.says.at(-1)?.words).toBe('Good.');
  await shot(phone, 'comment-kept-390');
  // The same comments stand in the item, and one is written there: nobody has to leave it.
  await phone.goto(await itemAddress());
  await phone.locator('[data-item-tab]').nth(1).click({ timeout: 90_000 });
  await phone.locator('[data-comment-add]').click();
  await box(phone).fill('Who carries the water?');
  await done(phone, 'Keep').click();
  await phone.locator('[data-comments-send]').click();
  await phone.locator('[data-comments-send]').waitFor({ state: 'detached' });
  expect((await kept()).at(-1)).toMatchObject({ says: [{ by: 'owner', words: 'Who carries the water?', sent: true }] });
  expect(await phone.locator('[data-answer="approve"]').count(), 'Approve stands once').toBe(1);
  await shot(phone, 'item-comment-390');
});

test('Approve in two windows at once: one yes counts, and both say that it is approved', async () => {
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  for (const page of [phone, desk]) await page.goto(`${taskUrl()}?tab=design`);
  const button = (page: Page) => page.getByRole('button', { name: 'Approve version 1' });
  const ready = (page: Page) => button(page).and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
  await Promise.all([ready(phone), ready(desk)]);
  // Both presses go off at one moment: neither waits for what the other did.
  await Promise.all([phone, desk].map(page => button(page).evaluate(press => (press as HTMLElement).click())));
  for (const page of [phone, desk]) {
    await page.locator('[data-design="approved"]').waitFor({ timeout: 60_000 });
    expect(await button(page).count()).toBe(0);
  }
  await shot(phone, 'approved-390');
  await shot(desk, 'approved-1280');
  // A task's own page is never wider than a text is read well, so the list stays behind its button there.
  await listBehindButton(desk, 'approved, on the task');
  const answered = (await call('GET', `/v1/board/tasks/${task}`)) as Record<
    'card' | 'task',
    { history?: { type: string; text?: string }[] } | undefined
  >;
  const yes = ((answered.card ?? answered.task)?.history ?? []).filter(event =>
    event.text?.includes('approved design version'),
  );
  expect(yes).toHaveLength(1);
});

/** A spec long enough to be scrolled, with every section a large task must have. */
const SPEC = [
  ['Goal', 'Every bed has its own hose.'],
  ['Done when', '- G1: every bed is wet before sunrise'],
  ['Fits with the open work', 'nothing fits: it stands alone'],
  ['Approach', Array.from({ length: 40 }, (_, at) => `Bed ${at + 1} gets its own hose.`).join('\n\n')],
  ['Decisions', '- as it was [rule]\n- the hoses are red [new]'],
  ['Not doing', 'No pond.'],
  ['Risk', 'A hose can leak.'],
  ['Repos', 'garden'],
  ['Built check', '- run: `bun test` (proves G1)'],
  ['Proven check', 'none'],
  ['Rollback', 'Roll up the hoses.'],
  ['Plans', '- lay the hoses\n- set the clock'],
]
  .map(([name, words]) => `## ${name}\n\n${words}\n`)
  .join('\n');

test('an item shows what its task has to read: one item asks for the yes to the spec, every other only reads it', async () => {
  const as = async (method: string, path: string, body: unknown): Promise<unknown> => {
    const answer = await world.adminCall(method, path, body, LEAD_FERRET);
    expect(answer.status, `${method} ${path}: ${answer.text.slice(0, 400)}`).toBeLessThan(300);
    return JSON.parse(answer.text);
  };
  type Read = Record<'card' | 'task', { work: { next?: string[] } } | undefined>;
  const work = async (id: string) => {
    const read = (await call('GET', `/v1/board/tasks/${id}`)) as Read;
    return (read.card ?? read.task)?.work;
  };
  // The Discovery ends with its answer and the task that comes out of it, which is written down and waits for a yes.
  await as('POST', `/v1/board/tasks/${task}/answer`, {
    answer: 'There is water for every bed, and before sunrise the least is lost.',
    next: [{ kind: 'make', title: 'Lay the hoses', change: 'Every bed gets its own hose.' }],
  });
  const next = (await work(task))?.next?.[0] ?? '';
  expect(next).toMatch(/^[A-Z][0-9]+$/u);
  await as('POST', `/v1/board/tasks/${next}/triage`, { triage: triaged('make') });
  if (!JSON.stringify(await work(next)).includes('"stage":"spec"'))
    await as('POST', `/v1/board/tasks/${next}/stage`, { stage: 'spec' });
  await as('PUT', `/v1/board/tasks/${next}/spec`, { markdown: SPEC });
  const asks = await itemAddress('Approve the spec: Lay the hoses');
  const topic = (await as('POST', '/v1/topics', {
    topic: { title: 'Hoses', premise: 'What the hoses look like.', context: '', tabs: [] },
  })) as { id: string };
  const made = (await as('POST', '/v1/agendas', {
    agenda: {
      title: 'Which colour for the hoses?',
      topic: topic.id,
      premise: `The hoses of &${next} can be green or red.`,
      context: '',
      whereWeAre: 'Nothing is bought yet.',
      rounds: [{ action: { type: 'got-it' }, after: 'I buy them.' }],
      // Its task stands in its words alone, as most ferrets write it.
      links: { tasks: [], artifacts: [] },
    },
    urgency: 1,
  })) as { id: string };
  // What was found and designed in the Discovery stands in the items of the task that came from it.
  const all = ['Now', 'From discovery', 'Design', 'Spec', 'Plans'];
  for (const { page } of windows) {
    const width = page.viewportSize()?.width ?? 0;
    const tabs = page.locator('[data-item-tab]');
    const tab = (name: string) => tabs.filter({ hasText: name });
    const pictures = async (name: string): Promise<void> => {
      for (const colorScheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme });
        await shot(page, `${name}-${width}-${colorScheme}`);
      }
    };
    await page.goto(asks);
    await tab('Plans').waitFor({ timeout: 90_000 });
    // The one the yes is for stands before the others.
    expect(await tabs.allInnerTexts()).toEqual(['Now', 'Spec', 'From discovery', 'Design', 'Plans']);
    expect(await tab('Now').getAttribute('aria-selected')).toBe('true');
    const approve = page.locator('[data-answer="approve"]');
    await approve.and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
    await tab('Spec').click();
    await tab('Spec').and(page.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
    await approve.and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
    await tab('Spec').evaluate(each => each.scrollIntoView({ block: 'center' }));
    await pictures('spec-asks');
    // Deep in the text the answers are still in sight, once.
    await page.getByText('Bed 15 gets its own hose.').evaluate(line => line.scrollIntoView({ block: 'center' }));
    const box = await approve.boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0), `Approve is in sight at ${width}`).toBeLessThanOrEqual(
      page.viewportSize()?.height ?? 0,
    );
    await pictures('spec-foot');
    // At the end of a long spec one line over the answers leads back to the note that scrolled away, and is gone where the note stands.
    const lead = page.locator('[data-note-line]');
    const card = page.locator('[data-note-before-yes]');
    const red = card.getByText('the hoses are red');
    await page.getByText('Bed 40 gets its own hose.').evaluate(each => each.scrollIntoView({ block: 'end' }));
    await lead.and(page.locator('[data-note-line=""]')).waitFor();
    const [over, yes] = [await lead.boundingBox(), await approve.boundingBox()];
    expect((over?.y ?? 9_999) + (over?.height ?? 0), `the line stands over Approve at ${width}`).toBeLessThanOrEqual(
      yes?.y ?? 0,
    );
    expect(over?.height ?? 99, 'one line, never more').toBeLessThanOrEqual(48);
    expect(await lead.evaluate(each => each.scrollWidth <= each.clientWidth), `the whole line at ${width}`).toBe(true);
    await pictures('note-line');
    const close = page.locator('[data-ask-close]');
    expect(
      await close.evaluate(each => {
        const { x, y, width: wide, height } = each.getBoundingClientRect();
        return each.contains(document.elementFromPoint(x + wide / 2, y + height / 2));
      }),
      `the X is free over a long spec at ${width}`,
    ).toBe(true);
    await lead.click();
    await page.locator('[data-note-line="in-sight"]').waitFor({ state: 'attached' });
    expect(await lead.isVisible()).toBe(false);
    expect(await card.evaluate(each => each === document.activeElement)).toBe(true);
    // The page glides there: measured once it stands, two looks of a tenth of a second at one place.
    await card.evaluate(async each => {
      for (let at = Number.NaN, looks = 0; looks < 100; looks += 1) {
        const now = each.getBoundingClientRect().top;
        if (now === at) return;
        at = now;
        await new Promise(done => setTimeout(done, 100));
      }
    });
    const [note, still] = [await red.boundingBox(), await approve.boundingBox()];
    expect(note?.y ?? 0, `the note is in sight at ${width}`).toBeGreaterThan(0);
    expect((note?.y ?? 9_999) + (note?.height ?? 0)).toBeLessThanOrEqual(still?.y ?? 0);
    expect(still?.y, 'no button moved').toBe(yes?.y);
    const [top, whole] = [await page.locator('.fy-ask-head').boundingBox(), await card.boundingBox()];
    expect(whole?.y ?? 0, `the whole card stands under the head at ${width}`).toBeGreaterThanOrEqual(
      (top?.y ?? 9_999) + (top?.height ?? 0) - 1,
    );
    await pictures('note-back');
    for (const [name, words] of [
      ['From discovery', 'What it changes: Every bed gets its own hose.'],
      ['From discovery', 'before sunrise the least is lost'],
      ['Design', 'Line 1 of bed 1: it is watered before sunrise.'],
      ['Plans', 'lay the hoses'],
    ] as const) {
      await tab(name).click();
      await page
        .locator('[data-item-looked-up]')
        .getByText(words)
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 60_000 });
      expect(await approve.count(), `Approve stands once on ${name}`).toBe(1);
      if (name === 'From discovery') await pictures('from-discovery');
      if (name === 'Design' && width > 1000) {
        // Approved, and read in the item of another task: also deep in the text the list stands where it always does.
        await listBehindButton(page, 'approved, in an item');
        await listAtLeft(page, 'approved, in an item');
        await page
          .getByText('Line 18 of bed 1: it is watered')
          .evaluate(each => each.scrollIntoView({ block: 'center' }));
        await listAtLeft(page, 'approved, in an item, scrolled');
        await pictures('approved-list');
      }
    }
    // The ferret's own item about the same task: all of it is there to read, the yes is not.
    await page.goto(asks.replace(/[^/]+$/u, made.id));
    await tab('Plans').waitFor({ timeout: 90_000 });
    expect(await tabs.allInnerTexts()).toEqual(all);
    expect(await tab('Now').getAttribute('aria-selected')).toBe('true');
    await tab('Spec').click();
    await page.getByText('Bed 1 gets its own hose.').waitFor({ timeout: 60_000 });
    expect(await approve.count()).toBe(0);
    const line = page.locator('[data-asked-elsewhere]');
    await line.waitFor({ timeout: 60_000 });
    expect(await line.innerText()).toContain('waits for your yes in ^');
    await line.evaluate(each => each.scrollIntoView({ block: 'center' }));
    await pictures('spec-reads');
    await page.locator('[data-open-asking]').click();
    await approve.waitFor({ timeout: 90_000 });
    expect(new URL(page.url()).pathname.split('/').at(-1)).toBe(asks.split('/').at(-1));
  }
  const [phone] = windows.map(each => each.page);
  await phone?.locator('[data-answer="approve"]').and(phone.locator(':enabled')).click({ timeout: 90_000 });
  /** Waits for the yes: the board no longer asks for one to this version. */
  const state = async () =>
    (await call('GET', `/v1/board/tasks/${next}/spec`)) as { state: string; stage: string; canApprove: boolean };
  for (let wait = 0; wait < 40 && (await state()).canApprove; wait += 1) await sleep(500);
  const after = await state();
  say(`after the yes in the item: ${after.stage}, ${after.state}`);
  expect(after.canApprove).toBe(false);
  expect(after.stage === 'spec' ? after.state : 'approved').toBe('approved');
});
