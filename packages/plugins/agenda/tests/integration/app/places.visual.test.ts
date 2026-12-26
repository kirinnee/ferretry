/** The Agenda inbox on a phone: a row answers on its face, a changed round is refused, and a cut read says n+. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });

/**
 * THE ONE INBOX checks (requests first, one line of options, the agenda under its heading, full width; the old Topics and Log addresses; a full
 * list; who answered under Done). They live INSIDE the phone case below, as steps, so the browser tests stay as many as the cap allows; with `FY_INBOX_SHOTS_DIR` set the
 * scene is also photographed (390 and 1280, light and dark).
 */
const checks: Array<() => Promise<unknown>> = [];
const check = (_name: string, run: () => Promise<unknown>): void => {
  checks.push(run);
};

for (const mode of ['light', 'dark'] as const)
  check(`a full list (two requests, the heading, eight items) at 390 paint ${mode}`, () =>
    scene.open({ width: 390, scheme: mode }, async (page, run) => {
      await run.goto(`/?theme=watercolour-${mode}&style=paint&full=1&place=inbox`);
      await page.waitForSelector('[data-place-group="requests"]');
      expect(await page.$$eval('.fy-inbox-row', nodes => nodes.length)).toBe(8);
      await settled(page);
      await run.shot(page, `inbox-full-paint-390-${mode}`);
      expect(run.errors).toEqual([]);
    }),
  );

for (const width of [390, 1280]) {
  for (const [look, mode, query] of [
    ['studio', 'light', 'theme=studio-light'],
    ['studio', 'dark', 'theme=studio-dark'],
    ['paint', 'light', 'theme=watercolour-light&style=paint'],
    ['paint', 'dark', 'theme=watercolour-dark&style=paint'],
  ] as const) {
    check(`requests first, the agenda under its own heading, at ${width} ${look} ${mode}`, () =>
      scene.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/?${query}&place=inbox`);
        await page.waitForSelector('[data-place-group="requests"]');
        expect(await page.$('[data-places-nav]')).toBeNull();
        expect(await page.textContent('.fy-asks__title')).toBe('Inbox');
        // every option is on ONE line, and the list starts right under it
        expect(
          await page.evaluate(() => {
            const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
            const filters = document.querySelector('.fy-inbox-head__filters');
            return {
              line: (box('.fy-inbox-head')?.height ?? 99) <= 50,
              slides: filters === null || filters.clientHeight >= filters.scrollHeight,
              list: (box('[data-place-group="requests"]')?.top ?? 999) < 120,
            };
          }),
        ).toEqual({ line: true, slides: true, list: true });
        expect(await page.textContent('.fy-places__heading')).toBe('Agenda');
        // no "Needs you" on a row (the filter says it); the topic is quiet words in the row's one line, beside the answer
        expect(await page.$$eval('[data-row-state]', nodes => nodes.map(node => node.textContent))).toEqual([]);
        expect(await page.textContent('[data-ask="A1"] .fy-inbox-row__meta')).toContain('Phone file speed');
        // ONE row is about 70 px (five stand on the first screen), and a press in its MIDDLE opens it
        const box = await page.evaluate(() => {
          const rect = document.querySelector('[data-ask="A1"]')?.getBoundingClientRect();
          const h = (selector: string): string => {
            const found = document.querySelector(`[data-ask="A1"] ${selector}`)?.getBoundingClientRect();
            return found === undefined ? '-' : `${Math.round(found.height)}`;
          };
          const parts = `row ${Math.round(rect?.height ?? 0)} main ${h('.fy-inbox-row__main')} open ${h('.fy-ask-row__open')} title ${h('.fy-ask-row__title')} meta ${h('.fy-inbox-row__meta')} topic ${h('.fy-topic-text')} more ${h('.fy-ask-row__more')}`;
          return rect === undefined
            ? null
            : { height: rect.height, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, parts };
        });
        expect(box?.height ?? 999, `a row is at most 84 px high: ${box?.parts}`).toBeLessThanOrEqual(84);
        const target = await page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y)?.closest('button')?.classList.contains('fy-ask-row__open') === true,
          { x: box?.x ?? 0, y: box?.y ?? 0 },
        );
        expect(target, 'the middle of a row is its open button').toBe(true);
        // only a plain "Got it" is a button on a row; an item with more than one answer opens on a press
        expect(await page.$('[data-ask="A1"] [data-row-answer]')).toBeNull();
        expect(await page.textContent('[data-ask="A6"] [data-row-answer]')).toBe('Got it');
        expect(
          await page.textContent('[data-place-group="requests"]'),
          'no "Opens the page" on a Request',
        ).not.toContain('Opens the');
        // the search is an icon at the head; it opens the box
        expect(await page.$('[data-place-search]')).toBeNull();
        await page.click('[data-search-toggle]');
        await page.waitForSelector('[data-place-search] input');
        expect(await page.getAttribute('[data-place-search] input', 'placeholder')).toBe('Search the inbox');
        await page.click('[data-search-toggle]');
        // "Sort quickly" and the clearing are one "…" menu
        await page.click('[data-agenda-more]');
        expect(await page.$('[data-sort-quickly]')).not.toBeNull();
        expect(await page.$('[data-agenda-clear-agents-button]')).not.toBeNull();
        await page.click('[data-agenda-more]');
        // each Request has a sign and a button of its own
        expect(await page.$$eval('[data-place-group="requests"] .fy-request-row__sign', nodes => nodes.length)).toBe(2);
        expect(await page.$$eval('[data-request-open]', nodes => nodes.map(node => node.textContent))).toEqual([
          'Open',
          'Enter',
        ]);
        // the group stands above the heading, and the heading above the agenda's first row
        const order = await page.evaluate(() => {
          const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1;
          return [top('[data-place-group="requests"]'), top('.fy-places__heading'), top('[data-ask="A1"]')];
        });
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        if (width === 1280)
          expect(
            await page.evaluate(
              () => (document.querySelector('.fy-places')?.getBoundingClientRect().width ?? 0) > 1000,
            ),
            'the list takes the whole place at 1280',
          ).toBe(true);
        expect(await page.$('[data-agenda-more]'), 'the rare things are behind a "…" menu').not.toBeNull();
        await settled(page);
        await run.shot(page, `inbox-${look}-${width}-${mode}`);
        expect(run.errors).toEqual([]);
      }),
    );
  }
}
check(
  'under Done the quiet line says who answered for him, whole and on one line at 390, however long the topic is',
  () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&style=paint&place=inbox&answered=1');
      await page.waitForSelector('[data-inbox-filter="done"]');
      await page.click('[data-inbox-filter="done"]');
      await page.waitForSelector('[data-ask="A30"] [data-answered-by]');
      await page.waitForFunction(() => document.querySelector('[data-ask="A30"] .fy-topic-text') !== null);
      await settled(page);
      const lines = await page.$$eval('[data-ask] .fy-inbox-row__meta', nodes =>
        nodes.map(node => {
          const by = node.querySelector<HTMLElement>('[data-answered-by]');
          const age = node.querySelector<HTMLElement>('.fy-ask-row__age');
          // By the hair: a box a fraction of a pixel too narrow already draws "…".
          const cut = (part: HTMLElement | null) => {
            if (part === null) return false;
            const words = document.createRange();
            words.selectNodeContents(part);
            return words.getBoundingClientRect().right > part.getBoundingClientRect().right + 0.01;
          };
          return {
            by: by?.textContent ?? null,
            whole: !cut(by) && !cut(age),
            oneLine: node.getBoundingClientRect().height < 40,
            inside: node.scrollWidth <= node.clientWidth + 1,
          };
        }),
      );
      expect(lines.map(line => line.by?.toLowerCase() ?? null)).toEqual([
        'answered by mira',
        null,
        'answered by warden',
        'answered for you',
        null,
      ]);
      expect(lines.filter(line => !line.whole || !line.oneLine || !line.inside)).toEqual([]);
      await run.shot(page, 'done-who-answered-paint-390-light');
      expect(run.errors).toEqual([]);
    }),
);
/** The free space between the press for all and the drawn arrow beside it, in CSS pixels. */
const toArrow = `document.querySelector('.fy-notice-pile__chevron path').getBoundingClientRect().left -
  document.querySelector('[data-notice-pile-got-it]').getBoundingClientRect().right`;
/** How high the row of many notices is, in CSS pixels. */
const pileRow = `document.querySelector('.fy-notice-pile__row').getBoundingClientRect().height`;
/** The free space between the bottom of one thing and the top of the next, in CSS pixels. */
const spaceBelow = `(() => {
  const box = query => document.querySelector(query).getBoundingClientRect();
  return box('[data-notice-pile-got-it]').top - box('[data-notice-pile] li:last-child').bottom;
})()`;
const noticesSent = `(window.noticesSent ?? []).map(each => [each.act, each.asks.map(ask => ask.id)])`;
for (const [width, mode] of [
  [390, 'light'],
  [1280, 'dark'],
] as const)
  check(
    `a notice waits after the question, one that only tells is seen by being looked at, the older ones go by one press, at ${width}`,
    () =>
      scene.open({ width, scheme: mode }, async (page, run) => {
        const ids = async () =>
          await page.$$eval('[data-ask]', nodes => nodes.map(node => node.getAttribute('data-ask')));
        await run.goto(`/?theme=watercolour-${mode}&style=paint&place=inbox&notices=1`);
        await page.waitForSelector('[data-ask="A51"] [data-row-answer]');
        expect(await ids(), 'the question first, then the Got its').toEqual(['A50', 'A51', 'A52']);
        expect(await page.textContent('[data-inbox-filter="needs"]')).toBe('Needs you 3');
        await settled(page);
        await run.shot(page, `notices-needs-you-${width}`);
        await page.click('[data-inbox-filter="updates"]');
        await page.waitForSelector('[data-notice-pile="older"]');
        expect(await ids(), 'the older ones are one closed row').toEqual(['A70', 'A71']);
        expect(await page.textContent('[data-notice-pile="older"]')).toBe('3 older noticesGot it, all 3');
        expect(await page.evaluate(pileRow), 'one row, as high as a row').toBeLessThanOrEqual(64);
        expect(await page.$('[data-ask="A70"] [data-row-answer]'), 'nothing to press on it').toBeNull();
        await settled(page);
        expect(await page.evaluate(toArrow), 'a tap meant to open does not clear them').toBeGreaterThanOrEqual(16);
        await run.shot(page, `notices-updates-${width}`);
        await page.click('[data-inbox-filter="done"]');
        await page.waitForSelector('[data-ask="A70"] [data-row-state]');
        expect(await page.evaluate(noticesSent), 'both were on the screen, and then left').toEqual([
          ['seen', ['A70', 'A71']],
        ]);
        expect(await page.textContent('[data-ask="A70"] [data-row-state]')).toBe('Seen');
        await settled(page);
        await run.shot(page, `notices-done-${width}`);
        await page.click('[data-inbox-filter="updates"]');
        await page.click('[data-notice-pile-open]');
        expect(await ids()).toEqual(['A80', 'A81', 'A82']);
        await page.click('[data-notice-pile-got-it]');
        await page.waitForSelector('[data-notice-pile]', { state: 'detached' });
        expect(await ids()).toEqual([]);
        expect(run.errors).toEqual([]);
      }),
  );
for (const [width, mode] of [
  [390, 'light'],
  [390, 'dark'],
  [1280, 'dark'],
] as const)
  check(
    `six notices of the Warden about ferrets are one row, and a told row below the edge of the screen is not seen, at ${width} ${mode}`,
    () =>
      scene.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/?theme=watercolour-${mode}&style=paint&place=inbox&notices=1&many=1&flags=1`);
        await page.waitForSelector('[data-notice-pile="flags"]');
        expect(await page.textContent('[data-inbox-filter="needs"]')).toBe('Needs you 4');
        expect(await page.textContent('[data-notice-pile="flags"]')).toBe('Warden: 6 ferrets to look at');
        expect(await page.evaluate(pileRow), 'one row, as high as a row').toBeLessThanOrEqual(64);
        await settled(page);
        await run.shot(page, `notices-warden-closed-${width}-${mode}`);
        await page.click('[data-notice-pile-open]');
        await page.waitForSelector('[data-ask="A60"]');
        await settled(page);
        await run.shot(page, `notices-warden-open-${width}-${mode}`);
        expect(await page.evaluate(spaceBelow), 'the press for all stands under the last row').toBeGreaterThanOrEqual(
          4,
        );
        await page.click('[data-inbox-filter="updates"]');
        await page.waitForSelector('[data-ask="A113"]');
        await settled(page);
        await page.click('[data-inbox-filter="needs"]');
        await page.waitForFunction('(window.noticesSent ?? []).length > 0');
        const sent = (await page.evaluate(noticesSent)) as [string, string[]][];
        expect(sent.map(([act]) => act)).toEqual(['seen']);
        expect(sent[0]?.[1]).toContain('A70');
        if (width === 390) expect(sent[0]?.[1], 'the last one stood below the screen').not.toContain('A113');
        expect(run.errors).toEqual([]);
      }),
  );
check('without any Request there is no second heading', () =>
  scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
    await run.goto('/?theme=studio-light&place=inbox&norequests=1');
    await page.waitForSelector('[data-search-toggle]');
    expect(await page.$('[data-place-group="requests"]')).toBeNull();
    expect(await page.$('.fy-places__heading')).toBeNull();
    expect(run.errors).toEqual([]);
  }),
);
check('an old address of the Topics or the Log is the Inbox', () =>
  scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
    for (const place of ['topics', 'log']) {
      await run.goto(`/?theme=studio-light&place=${place}`);
      await page.waitForSelector('[data-current-place="inbox"]');
    }
    expect(run.errors).toEqual([]);
  }),
);

describe('the agenda inbox (phone)', () => {
  it('answers on its face, refuses a changed round, and shows n+ for a cut read', async () => {
    await scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&cut=1&stale=1');
      await page.waitForSelector('[data-ask="A6"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-answer]');
      expect(await page.textContent('[data-ask="A6"] [data-row-answer]')).toBe('Got it');
      expect(await page.textContent('[data-ask="A7"] [data-row-answer]')).toBe('Got it');
      expect(
        await page.textContent('[data-inbox-filter="needs"]'),
        'a cut read never shows an exact-looking number',
      ).toMatch(/Needs you \d+\+$/u);
      // The writer rewrote A7's round after it was drawn: the machine refuses the tap, and the row is back with the reason.
      await page.click('[data-ask="A7"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-refused]');
      expect(await page.textContent('[data-ask="A7"] [data-row-refused]')).toBe(
        'Your answer did not count: this changed in the meantime. Look at it again.',
      );
      await settled(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'nothing scrolls sideways',
      ).toBe(true);
      // And the number on a place's tab is whole: nothing of it is cut away.
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('[data-places-nav] [data-place]')].flatMap(tab => {
          const box = tab.getBoundingClientRect();
          const nav = (tab.parentElement as HTMLElement).getBoundingClientRect();
          return [...tab.querySelectorAll('span')].flatMap(part => {
            const inner = part.getBoundingClientRect();
            const inside =
              inner.top >= Math.max(box.top, nav.top) && inner.bottom <= Math.min(box.bottom, nav.bottom) + 0.5;
            return inside ? [] : [`${tab.getAttribute('data-place')}: ${part.textContent}`];
          });
        }),
      );
      expect(cut).toEqual([]);
      expect(run.errors).toEqual([]);
    });
    await Promise.all(checks.map(run => run()));
  });
});
