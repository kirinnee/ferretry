/**
 * WHAT STANDS OVER A PART STAYS IN THE PART, for real: the real daemon, real Chrome, a phone and a wide window. The buttons over a graph and the marks over a chart
 * have layers of their own; a text scrolls under the bars of the page that holds it, and so do they.
 *
 * - an item's own page: its title bar, and in full screen the one slim bar; a chat: the message box under it. The text is scrolled in small steps, and at each one
 *   the bar is asked, point by point, what lies on top there. The row counts how often a button or a mark was behind the bar, so it cannot be green for nothing;
 * - a note of a chart opened beside the bar is whole: nothing of the page lies over it; the numbers of a bar under a resting pointer go when the text scrolls;
 * - on a phone the numbers of a tapped bar, and a tapped note, are whole at once, wherever their place in the text is: over the answers of an item, of a design and
 *   of a spec, and over the message box of a chat; a tap closes them, and the answers can be pressed;
 * - a spec that waits for a yes draws a picture of its ferret's, with the words and the address of it under it.
 *
 * The chat and the spec's picture need the compiled program (FY_FACE_FYD, as `reply-card-in-chat.realworld.test.ts`): a daemon run from its source reads no transcript here.
 * Every word is made up. With FY_MARKS_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_MARKS_SHOTS_DIR;
const COMPILED = (process.env.FY_FACE_FYD ?? '') !== '';
const say = (line: string): void => void process.stderr.write(`[marks] ${line}\n`);
const FENCE = '```';
const WORDS = Array.from({ length: 12 }, (_, at) => `Line ${String(at + 1)} of what the beds need in a dry week.`);
const TEXT = [
  '# The garden',
  ...WORDS,
  `${FENCE}graph title="Who waters what"\nnode tap "The tap"\nnode bed "The bed"\nnode shed "The shed"\ntap -> bed\nshed -> tap\nshed -> bed "by hand"\n${FENCE}`,
  ...WORDS,
  `${FENCE}chart\nkind: bar\ntitle: Water in a week\nx: [Mon, Tue, Wed]\ny: { label: litres }\nannotations:\n  - at: [Tue, 18]\n    text: The hose leaked\nseries:\n  - name: beds\n    data: [12, 18, 15]\n${FENCE}`,
  ...WORDS,
  ...WORDS,
].join('\n\n');
/** The same without its heading, for a section of a spec. */
const IN_A_SECTION = TEXT.split('\n\n').slice(1).join('\n\n');
/** A picture of beds in two greens, 480 by 300. */
const BEDS = ((): Buffer => {
  const [wide, high] = [480, 300];
  const raw = Buffer.alloc((wide * 3 + 1) * high);
  for (let y = 0; y < high; y += 1)
    for (let x = 0; x < wide; x += 1)
      raw.set((x >> 5) % 2 === (y >> 5) % 2 ? [80, 150, 90] : [60, 112, 68], y * (wide * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(wide, 0);
  head.writeUInt32BE(high, 4);
  head.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
})();

let world: World;
const contexts: BrowserContext[] = [];
const pages = new Map<number, Page>();
let page: Page;
let item = '';
/** An item with two yeses, each at the foot of its own tab. */
let both = '';
let task = '';

const call = async (method: string, path: string, body?: unknown, by?: string): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body, by);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${String(answer.status)}: ${answer.text.slice(0, 400)}`);
  return JSON.parse(answer.text);
};
const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
const shot = async (name: string): Promise<void> => {
  if (shots !== undefined)
    await page.screenshot({
      path: `${shots}/${name}-${String(page.viewportSize()?.width ?? 0)}.jpg`,
      type: 'jpeg',
      quality: 72,
    });
};

/** Pairs the browser of this page with the machine. */
const paired = async (each: Page): Promise<Page> => {
  const target = await world.pairTarget();
  await each.goto(target.url);
  await each.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(each);
  await each.getByRole('button', { name: 'Connect' }).click();
  const offer = each.locator('[data-first-passkey-offer]');
  await offer.or(each.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible())
    await each
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await each.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  return each;
};
/** The phone is a phone (a finger), the wide window has a mouse: a part shows a card in its own place in the text on the one, and beside its mark on the other. */
const use = (width: number): void => {
  const one = pages.get(width);
  if (one === undefined) throw new Error(`no page of ${String(width)}`);
  page = one;
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  const compiled = COMPILED ? { daemonBinary: process.env.FY_FACE_FYD as string } : {};
  world = await startWorld({ seed: 37, talk: true, board: false, ...compiled });
  const media = join(world.daemon.home, 'state', 'ferrets', 'sessions', TALK_FERRET, 'media');
  await mkdir(media, { recursive: true, mode: 0o700 });
  await writeFile(join(media, 'bed.png'), BEDS);

  const made = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Lay the hoses',
    assignee: TALK_FERRET,
    ask: { text: 'Lay the hoses, please', source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  task = (made.task ?? made.card)?.id ?? '';
  const answers = {
    doneCheckable: true,
    placeKnown: true,
    approachKnown: true,
    inputsReachable: true,
    noBlockingUnknowns: true,
    easyToUndo: true,
  };
  await call('POST', `/v1/board/tasks/${task}/triage`, {
    triage: {
      kind: 'make',
      size: 'large',
      clarity: { answers, goalUnclear: false },
      assumptions: [],
      discovery: null,
      risk: { level: 'low', tags: [] },
      emergency: false,
    },
  });
  if (!JSON.stringify(await call('GET', `/v1/board/tasks/${task}`)).includes('"stage":"spec"'))
    await call('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec' }, TALK_FERRET);
  const spec = [
    ['Goal', 'The beds are wet by eight, and nobody waits.\n\n![the bed in June](media:bed.png)'],
    ['Done when', '- G1: the beds are wet'],
    ['Fits with the open work', 'nothing fits: it stands alone'],
    ['Approach', `A hose for each bed.\n\n${IN_A_SECTION}`],
    ['Decisions', '- as it was [rule]'],
    ['Not doing', 'No new tap.'],
    ['Risk', 'A hose can leak.'],
    ['Repos', 'shop'],
    ['Built check', '- run: `bun test` (proves G1)'],
    ['Proven check', 'none'],
    ['Rollback', 'Roll the hoses up.'],
    ['Plans', '- lay them'],
  ]
    .map(([name, words]) => `## ${name}\n\n${words}\n`)
    .join('\n');
  await call('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec }, TALK_FERRET);
  const topic = (await call(
    'POST',
    '/v1/topics',
    { topic: { title: 'Garden', premise: 'The beds stay wet.', context: '', tabs: [] } },
    TALK_FERRET,
  )) as { id: string };
  const shown = (await call(
    'POST',
    '/v1/agendas',
    {
      item: {
        topic: topic.id,
        title: 'The beds',
        type: 'got-it',
        overview: [{ label: 'You wanted', text: 'Wet beds' }],
        now: 'The plan is ready.',
        after: 'Then I lay the hoses.',
        tabs: [
          { id: 'look', title: 'Look', body: TEXT },
          { id: 'spec', 'from-work': 'spec', task },
        ],
      },
    },
    TALK_FERRET,
  )) as { id: string };
  item = shown.id;

  const found = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Water the garden',
    assignee: TALK_FERRET,
    ask: { text: 'How shall the garden be watered?', source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  const design = (found.task ?? found.card)?.id ?? '';
  await call('POST', `/v1/board/tasks/${design}/triage`, {
    triage: {
      kind: 'find-out',
      size: 'large',
      clarity: { answers: { ...answers, approachKnown: false }, goalUnclear: false },
      assumptions: [],
      discovery: null,
      risk: { level: 'low', tags: [] },
      emergency: false,
    },
  });
  const sheets = [TEXT, '# The shed\n\nIt stays.'].map((text, at) => ({
    text,
    id: `page-${String(at + 1)}`,
    title: ['Overview', 'The shed'][at],
    sha: createHash('sha256').update(text).digest('hex'),
    bytes: Buffer.byteLength(text),
  }));
  for (const { sha, text } of sheets)
    await call('PUT', `/v1/board/tasks/${design}/design/parts/${sha}`, { kind: 'page', text });
  await call('PUT', `/v1/board/tasks/${design}/design`, {
    content: { pages: sheets.map(({ text: _text, ...page }) => page), pictures: [] },
  });
  both = (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: {
          topic: topic.id,
          title: 'Read how the shed gets its tap',
          type: 'got-it',
          overview: [{ label: 'The question', text: 'A tap beside the shed door, or one behind it' }],
          now: 'A drawing and a written plan stand side by side.',
          after: 'The plumber comes on Friday.',
          tabs: [
            { id: 'design', 'from-work': 'design', task: design },
            { id: 'spec', 'from-work': 'spec', task },
          ],
        },
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;

  const phone = await world.phone();
  const wide = await phone.context.browser()?.newContext({ viewport: { width: 1280, height: 844 } });
  if (wide === undefined) throw new Error('no browser');
  contexts.push(phone.context, wide);
  pages.set(390, await paired(phone.page));
  pages.set(1280, await paired(await wide.newPage()));
});
afterAll(async () => {
  for (const each of contexts) await each.close().catch(() => undefined);
  await world?.stop().catch(() => undefined);
});

interface Looked {
  /** At how many steps a button or a mark of a part was behind the bar. */
  readonly graph: number;
  readonly chart: number;
  /** What of a part lay over the bar, by its class, with how many points. */
  readonly over: Readonly<Record<string, number>>;
}
/** Scrolls each part of the text past the bar in steps of 6 px, once it is drawn, and asks at each step what lies on top of the bar. */
const lookOver = (bar: string): Promise<Looked> =>
  page.evaluate(async selector => {
    const shown = (each: Element): boolean => each.getBoundingClientRect().width > 0;
    const box = [...document.querySelectorAll<HTMLElement>(selector)].find(shown);
    const parts = [...document.querySelectorAll<HTMLElement>('.dh-doc .part')].filter(shown);
    let scroller: HTMLElement | null = parts[0]?.parentElement ?? null;
    while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    if (box === undefined || scroller === null) throw new Error(`no ${selector}, no part, or nothing scrolls`);
    const over: Record<string, number> = {};
    const seen = { graph: 0, chart: 0 };
    const meets = (one: DOMRect, other: DOMRect): boolean =>
      one.width > 0 &&
      one.bottom > other.top &&
      one.top < other.bottom &&
      one.right > other.left &&
      one.left < other.right;
    for (const part of parts) {
      part.scrollIntoView({ block: 'center' });
      for (let wait = 0; wait < 100 && part.querySelector('.gr-zoom, .chart-mark') === null; wait += 1)
        await new Promise(done => setTimeout(done, 50));
      // A chat learns the height of its messages while it scrolls, and the text jumps: a part whose signs never came behind the bar is brought there again.
      const before = seen.graph + seen.chart;
      for (let tries = 0; tries < 15 && seen.graph + seen.chart === before; tries += 1) {
        if (tries > 0) await new Promise(done => setTimeout(done, 200));
        scroller.scrollTop += part.getBoundingClientRect().top - box.getBoundingClientRect().bottom - 20;
        for (let step = 0; step < 300; step += 1) {
          await new Promise(done => requestAnimationFrame(done));
          const r = box.getBoundingClientRect();
          if (part.getBoundingClientRect().bottom < r.top - 20) break;
          for (const [name, sign] of [
            ['graph', '.gr-zoom'],
            ['chart', '.chart-mark'],
          ] as const)
            if ([...part.querySelectorAll(sign)].some(each => meets(each.getBoundingClientRect(), r))) seen[name] += 1;
          for (let x = r.left + 3; x < r.right; x += 12)
            for (let y = r.top + 3; y < r.bottom; y += 8) {
              const top = document.elementFromPoint(x, y);
              if (top?.closest('.dh-doc .part') == null || box.contains(top)) continue;
              const name = String((top.closest('[class]') as HTMLElement).getAttribute('class')).slice(0, 60);
              over[name] = (over[name] ?? 0) + 1;
            }
          const was = scroller.scrollTop;
          scroller.scrollTop += 6;
          if (scroller.scrollTop === was) break;
        }
      }
    }
    return { ...seen, over };
  }, bar);

const openTab = async (name: string): Promise<void> => {
  const tab = page.locator('[data-item-tab]').filter({ hasText: name }).first();
  await there(tab, `tab-${name}`);
  await tab.click({ timeout: 60_000 });
};
/** Waits for it; when it does not come, what stands there instead is said and kept as a picture. */
const there = async (what: Locator, name: string): Promise<void> => {
  await what.waitFor({ timeout: 60_000 }).catch(async (why: unknown) => {
    await shot(`no-${name}`);
    say(`no ${name}: ${(await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 900)}`);
    throw why;
  });
};
/** A part is drawn when it comes near the screen, so each is brought there once. */
const partsDrawn = async (): Promise<void> => {
  for (const [part, sign] of [
    ['graph', '.gr-zoom'],
    ['chart', '.chart-mark'],
  ] as const) {
    const figure = page.locator(`.dh-doc .part-${part}`).filter({ visible: true }).first();
    await there(figure, part);
    // A chat that is still getting its message goes back to its end, unless a person scrolled it (a wheel says so); a part is drawn only near the screen.
    for (let tries = 0; tries < 60 && (await figure.locator(sign).count()) === 0; tries += 1) {
      await figure.evaluate(each => {
        each.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -1 }));
        each.scrollIntoView({ block: 'center' });
      });
      await page.waitForTimeout(1_000);
    }
    expect(await figure.locator(sign).count(), `the ${part} is drawn`).toBeGreaterThan(0);
  }
};
const isUnder = (looked: Looked, where: string): void => {
  say(`${where}: ${JSON.stringify(looked)}`);
  expect(looked.over, `${where}: nothing of a part over the bar`).toEqual({});
  expect(looked.graph, `${where}: the graph's buttons were behind the bar`).toBeGreaterThan(0);
  expect(looked.chart, `${where}: the chart's marks were behind the bar`).toBeGreaterThan(0);
};

/** Taps a bar of the chart, or the mark of its note, with the chart's top edge at `top`, and counts the points of what opened that something else covers. */
const coveredAfterTap = async (
  top: number,
  what: '[data-pop-id]' | '.chart-mark-ann' = '[data-pop-id]',
): Promise<{ readonly points: number; readonly covered: number; readonly overTheMark: boolean }> => {
  const chart = page.locator('.dh-doc .part-chart').filter({ visible: true }).first();
  const stands = (): Promise<number> => chart.evaluate(each => Math.round(each.getBoundingClientRect().top));
  // A chat that has just opened goes to its end once more, so the place is asked for until the chart stands there.
  for (let tries = 0; tries < 8 && (tries === 0 || Math.abs((await stands()) - top) > 2); tries += 1) {
    await chart.evaluate((each, want) => {
      let scroller: HTMLElement | null = each.parentElement;
      while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      if (scroller === null) return;
      // A chat stays where it is only when a person scrolled it: a wheel says so.
      scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -1 }));
      scroller.scrollTop += each.getBoundingClientRect().top - want;
    }, top);
    await page.waitForTimeout(600);
  }
  expect(Math.abs((await stands()) - top), `the chart stands at ${String(top)}`).toBeLessThanOrEqual(2);
  const spot = await chart.evaluate((each, marks) => {
    for (const mark of each.querySelectorAll(marks)) {
      const r = mark.getBoundingClientRect();
      const x = r.left + r.width / 2;
      for (let y = r.top + 4; y < r.bottom; y += 8) if (mark.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return undefined;
  }, what);
  if (spot === undefined) throw new Error(`no bar in sight with the chart at ${String(top)}`);
  const card = page.locator('.dh-doc .dh-pop-slot > .dh-pop').filter({ visible: true }).first();
  for (let tries = 0; tries < 4 && !(await card.isVisible()); tries += 1) {
    await page.touchscreen.tap(spot.x, spot.y);
    await card.waitFor({ timeout: 3_000 }).catch(() => undefined);
  }
  await card.waitFor({ timeout: 3_000 });
  await page.waitForTimeout(300);
  expect(Math.abs((await stands()) - top), 'a tap moves nothing').toBeLessThanOrEqual(2);
  return card.evaluate((each, at) => {
    const r = each.getBoundingClientRect();
    const seen = { points: 0, covered: 0, overTheMark: each.contains(document.elementFromPoint(at.x, at.y)) };
    for (let x = r.left + 6; x < r.right - 4; x += 10)
      for (let y = r.top + 4; y < r.bottom - 3; y += 6) {
        seen.points += 1;
        if (!each.contains(document.elementFromPoint(x, y))) seen.covered += 1;
      }
    return seen;
  }, spot);
};

/** The chart's words are closed by a tap beside them, and then every button of the row at the foot can be pressed: nothing lies over it. */
const closesAgain = async (): Promise<{ readonly covered: readonly string[]; readonly free: readonly string[] }> => {
  const title = page.locator('.dh-doc .part-chart .chart-title').filter({ visible: true }).first();
  await title.tap();
  await page
    .locator('.dh-doc .dh-pop-slot > .dh-pop')
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'hidden', timeout: 5_000 });
  return page.evaluate(() => {
    const covered: string[] = [];
    const free: string[] = [];
    for (const button of document.querySelectorAll<HTMLElement>(
      '.fy-item__foot button, .fy-work-doc__actions button',
    )) {
      const r = button.getBoundingClientRect();
      // One further down the page is not on the screen.
      if (r.width === 0 || r.bottom > innerHeight) continue;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (button.contains(top)) free.push(button.textContent ?? '');
      else
        covered.push(
          `${button.textContent ?? ''} at ${String(Math.round(r.top))}, under ${top?.tagName ?? 'nothing'} ${top?.getAttribute('class') ?? ''}`,
        );
    }
    return { covered, free };
  });
};

/** `Look` has its answers under the box that scrolls; a design and a spec that wait for a yes have theirs at the foot of the text itself. */
for (const tab of ['Look', 'Design', 'Spec'] as const)
  for (const full of [false, true])
    test(`390: the numbers of a tapped bar, and a tapped note, are whole over the answers: ${tab}${full ? ', in full screen' : ''}`, async () => {
      use(390);
      for (const what of ['[data-pop-id]', '.chart-mark-ann'] as const)
        for (const top of [230, 330, 420, 500]) {
          await page.goto(at(`/agenda/${TALK_FERRET}/${tab === 'Look' ? item : both}`));
          // The tab of another task's document has the title of that task.
          await openTab(tab === 'Design' ? 'Water the garden' : tab);
          if (full) {
            await page.locator('[data-item-full]').filter({ visible: true }).first().click();
            await page.locator('[data-item-full="on"]').waitFor();
          }
          await partsDrawn();
          const where = `${tab}${full ? ' in full screen' : ''}, ${what}, chart at ${String(top)}`;
          const seen = await coveredAfterTap(top, what);
          await shot(`whole-${tab}-${full ? 'full-' : ''}${what === '.chart-mark-ann' ? 'note-' : ''}${String(top)}`);
          say(`whole, ${where}: ${JSON.stringify(seen)}`);
          expect(seen.points).toBeGreaterThan(40);
          expect(seen.covered, `covered, ${where}`).toBe(0);
          const { covered, free } = await closesAgain();
          if (tab === 'Design') expect(free).toContain('Approve this design');
          if (covered.length > 0) await shot(`covered-${tab}`);
          expect(covered, `under something, ${where}: ${covered.join('; ')}`).toEqual([]);
        }
    });

for (const width of [390, 1280]) {
  test(`${String(width)}: the title bar of an item, and its bar in full screen, lie over every button and mark of a part`, async () => {
    use(width);
    await page.goto(at(`/agenda/${TALK_FERRET}/${item}`));
    await openTab('Look');
    await partsDrawn();
    const looked = await lookOver('.fy-ask-head');
    await shot('item');
    isUnder(looked, `item ${String(width)}`);

    await page.locator('[data-item-full]').filter({ visible: true }).first().click();
    await page.locator('[data-item-full="on"]').waitFor();
    await partsDrawn();
    const full = await lookOver('.fy-item__full-bar');
    await shot('item-full');
    isUnder(full, `full screen ${String(width)}`);
  });

  test(`${String(width)}: a note opened beside the bar is whole`, async () => {
    use(width);
    await page.goto(at(`/agenda/${TALK_FERRET}/${item}`));
    await openTab('Look');
    await partsDrawn();
    const mark = page.locator('.dh-doc .part .chart-mark-ann').first();
    // The mark stands close under the bar.
    await mark.evaluate(each => {
      let scroller: HTMLElement | null = each.parentElement;
      while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const bar = document.querySelector('.fy-ask-head')?.getBoundingClientRect().bottom ?? 0;
      if (scroller !== null) scroller.scrollTop += each.getBoundingClientRect().top - bar - 6;
    });
    // No pointer rests on a bar of the chart, whose numbers would open too.
    await page.mouse.move(2, 2);
    await page.waitForTimeout(500);
    // On a phone the words stand in a place of their own in the text, in a wide window beside the mark. A chart that is drawn anew just then closes them, so it is asked again.
    const tip = page.locator('.dh-note-tip').first();
    for (let tries = 0; tries < 5 && !(await tip.isVisible()); tries += 1) {
      await mark.blur();
      await mark.focus();
      await tip.waitFor({ timeout: 3_000 }).catch(() => undefined);
    }
    await tip.waitFor({ timeout: 3_000 });
    await page.waitForTimeout(400);
    const covered = await page.evaluate(() => {
      const tip = document.querySelector('.dh-note-tip') as HTMLElement;
      const r = tip.getBoundingClientRect();
      const on: string[] = [];
      for (let x = r.left + 8; x < r.right - 6; x += 10)
        for (let y = r.top + 8; y < r.bottom - 6; y += 6) {
          const top = document.elementFromPoint(x, y);
          if (top === null || !tip.contains(top)) on.push(top?.getAttribute('class') ?? 'nothing');
        }
      return { box: [r.left, r.top, r.width, r.height].map(Math.round), words: tip.textContent, on: [...new Set(on)] };
    });
    await shot('note');
    say(`note ${String(width)}: ${JSON.stringify(covered)}`);
    expect(covered.words).toContain('The hose leaked');
    expect(covered.on).toEqual([]);
  });

  test.skipIf(width === 390)(
    `${String(width)}: a mark under the title bar stays under it while the numbers of another are open`,
    async () => {
      use(width);
      await page.goto(at(`/agenda/${TALK_FERRET}/${item}`));
      await openTab('Look');
      await partsDrawn();
      await page.mouse.move(2, 2);
      const card = page.locator('.dh-doc .part .dh-pop:not(.dh-pop-ghost)');
      // The numbered mark stands behind the bar, and the pointer goes to the foot of a bar of the chart in sight.
      await page.evaluate(() => {
        const mark = document.querySelector<HTMLElement>('.dh-doc .part .chart-mark-ann');
        let scroller: HTMLElement | null = mark?.parentElement ?? null;
        while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement;
        const bar = document.querySelector('.fy-ask-head')?.getBoundingClientRect();
        if (mark === null || scroller === null || bar === undefined) throw new Error('no mark or no bar');
        scroller.scrollTop += mark.getBoundingClientRect().top - bar.bottom + 24;
      });
      // A chart that is drawn anew just then closes its numbers, so the pointer comes again.
      for (let tries = 0; tries < 6 && !(await card.isVisible()); tries += 1) {
        await page.mouse.move(2, 2);
        await page.waitForTimeout(500);
        const spot = await page.evaluate(() => {
          const part = document.querySelector('.dh-doc .part .chart-mark-ann')?.closest('.part');
          const bar = (document.querySelector('.fy-ask-head') as HTMLElement).getBoundingClientRect();
          for (const each of part?.querySelectorAll('[data-pop-id]:not(.chart-mark-ann)') ?? []) {
            const r = each.getBoundingClientRect();
            for (let y = r.bottom - 6; y > bar.bottom + 60; y -= 8)
              if (each.contains(document.elementFromPoint(r.left + r.width / 2, y)))
                return { x: r.left + r.width / 2, y };
          }
          return undefined;
        });
        if (spot === undefined) continue;
        await page.mouse.move(spot.x, spot.y, { steps: 4 });
        await card.waitFor({ timeout: 3_000 }).catch(() => undefined);
      }
      await card.waitFor({ timeout: 3_000 }).catch(async (why: unknown) => {
        await shot('no-numbers');
        throw why;
      });
      await page.waitForTimeout(400);
      const seen = await page.evaluate(() => {
        const mark = document.querySelector('.dh-doc .part .chart-mark-ann') as HTMLElement;
        const bar = (document.querySelector('.fy-ask-head') as HTMLElement).getBoundingClientRect();
        const r = mark.getBoundingClientRect();
        const y = Math.min(bar.bottom - 3, r.top + r.height / 2);
        return {
          behind: r.top < bar.bottom - 6,
          over: mark.contains(document.elementFromPoint(r.left + r.width / 2, y)),
        };
      });
      await shot('open-beside');
      say(`open beside ${String(width)}: ${JSON.stringify(seen)}`);
      expect(seen).toEqual({ behind: true, over: false });
      expect(await card.count(), 'the numbers are still open').toBe(1);
    },
  );

  test.skipIf(width === 390)(
    `${String(width)}: a note the keyboard opened stands, though its Tab scrolled the text`,
    async () => {
      use(width);
      await page.goto(at(`/agenda/${TALK_FERRET}/${item}`));
      await openTab('Look');
      await partsDrawn();
      await page.mouse.move(2, 2);
      // The keyboard stands just before the chart, whose mark is out of sight.
      const below = await page.evaluate(() => {
        const chart = document.querySelector<HTMLElement>('.dh-doc .part-chart');
        let scroller: HTMLElement | null = chart?.parentElement ?? null;
        while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement;
        if (chart === null || scroller === null) throw new Error('no chart');
        const stop = document.createElement('button');
        stop.style.cssText = 'position: absolute; width: 1px; height: 1px';
        chart.before(stop);
        stop.focus({ preventScroll: true });
        const foot = scroller.getBoundingClientRect().bottom;
        scroller.scrollTop += chart.getBoundingClientRect().top - foot + 6;
        return (chart.querySelector('.chart-mark-ann')?.getBoundingClientRect().top ?? 0) > foot;
      });
      expect(below, 'the mark is out of sight').toBe(true);
      await page.keyboard.press('Tab');
      await page.waitForTimeout(600);
      const tip = page.locator('.dh-note-tip');
      await shot('keys');
      expect(await tip.isVisible(), 'the note stands').toBe(true);
      expect(await tip.innerText()).toContain('The hose leaked');
    },
  );

  test(`${String(width)}: a chart's numbers go when the text under them scrolls, and stay while it stands still`, async () => {
    use(width);
    await page.goto(at(`/agenda/${TALK_FERRET}/${item}`));
    await openTab('Look');
    await partsDrawn();
    const bar = page.locator('.dh-doc .part [data-pop-id]').filter({ visible: true }).first();
    await bar.evaluate(each => each.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(500);
    const box = (await bar.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    if (width === 390) await page.touchscreen.tap(x, y);
    else await page.mouse.move(x, y, { steps: 4 });
    const card = page.locator('.dh-doc .part .dh-pop:not(.dh-pop-ghost)');
    await card.waitFor({ timeout: 10_000 });
    const slotted = (await card.getAttribute('class'))?.includes('dh-pop-slotted') ?? false;
    await page.waitForTimeout(800);
    expect(await card.count(), 'standing still it stays').toBe(1);
    await shot('numbers');
    // With the pointer where it is: small steps without a stop, as a wheel makes them.
    const open = await bar.evaluate(async each => {
      let scroller: HTMLElement | null = each.parentElement;
      while (scroller !== null && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const open = '.dh-doc .part .dh-pop:not(.dh-pop-ghost)';
      const first = document.querySelector(open)?.textContent;
      const started = performance.now();
      let last = 0;
      while (performance.now() - started < 1200) {
        if (scroller !== null) scroller.scrollTop += 4;
        await new Promise(done => requestAnimationFrame(done));
        const card = document.querySelector(open);
        if (card?.textContent === first && getComputedStyle(card as Element).visibility === 'visible')
          last = performance.now() - started;
      }
      return Math.round(last);
    });
    say(`numbers ${String(width)}: in the text ${String(slotted)}, open for ${String(open)} ms of scrolling`);
    if (slotted) expect(open).toBeGreaterThan(1_000);
    else expect(open).toBeLessThan(150);
  });

  test.skipIf(!COMPILED)(
    `${String(width)}: a spec that waits for a yes draws its ferret's picture, with its words and its address under it`,
    async () => {
      use(width);
      for (const [where, url] of [
        ['task', at(`/task/${task}`)],
        ['item', at(`/agenda/${TALK_FERRET}/${item}`)],
      ] as const) {
        await page.goto(url);
        if (where === 'item') await openTab('Lay the hoses');
        const place = page.locator('[data-page-file="media:bed.png"]').filter({ visible: true }).first();
        await there(place, `place-${where}`);
        // A picture is read when it comes near the screen.
        await place.evaluate(each => each.scrollIntoView({ block: 'center' }));
        await there(place.locator('img'), `picture-${where}`);
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll<HTMLImageElement>('[data-page-file="media:bed.png"] img')].some(
              each => each.naturalWidth === 480,
            ),
          null,
          { timeout: 30_000 },
        );
        const name = await place.locator('figcaption.fy-page-picture__name').innerText();
        expect(name.replace(/\s+/gu, ' ')).toBe('the bed in June media:bed.png');
        await shot(`spec-${where}`);
      }
    },
  );
}

// The chats last: a chat that was open stays behind the page of an item, with the same parts in it.
for (const width of [390, 1280]) {
  test.skipIf(!COMPILED)(
    `${String(width)}: the message box lies over every button and mark of a chat's part`,
    async () => {
      use(width);
      await page.goto(at(`/ferrets/${TALK_FERRET}/chat`));
      await there(page.getByText('Ready.').first(), 'ready');
      if (width === 390) world.talk?.transcript.append([TEXT]);
      await partsDrawn();
      const looked = await lookOver('.fy-composer');
      await shot('chat');
      isUnder(looked, `chat ${String(width)}`);
    },
  );
}

test.skipIf(!COMPILED)('390: the numbers of a tapped bar are whole over the message box of a chat', async () => {
  use(390);
  await page.goto(at(`/ferrets/${TALK_FERRET}/chat`));
  await partsDrawn();
  for (const top of [230, 420, 520]) {
    const seen = await coveredAfterTap(top);
    await shot(`whole-chat-${String(top)}`);
    say(`whole in the chat, chart at ${String(top)}: ${JSON.stringify(seen)}`);
    expect(seen.points).toBeGreaterThan(100);
    expect(seen.covered, `covered with the chart at ${String(top)}`).toBe(0);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
});
