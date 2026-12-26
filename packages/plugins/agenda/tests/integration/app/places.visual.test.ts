/** The Agenda inbox on a phone: a row answers on its face, a changed round is refused, and a cut read says n+. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });

/**
 * THE ONE INBOX checks (requests first, one line of options, the agenda under its heading, full width; the old Topics and Log addresses; a full
 * list; who answered under Done). They live INSIDE the phone case below, as steps, so the browser tests stay as many as the cap allows; with `FY_INBOX_SHOTS_DIR` set the
 * scene is also photographed (390 and 1280, light and dark).
 */
const checks: Array<{ readonly name: string; readonly run: () => Promise<unknown> }> = [];
const check = (name: string, run: () => Promise<unknown>): void => {
  checks.push({ name, run });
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
        // ...but it is OUT OF SIGHT (a screen reader reads it): the tinted group keeps Requests and agenda apart, and a second title cost a row of height.
        expect(
          await page.evaluate(() => {
            const rect = document.querySelector('.fy-places__heading')?.getBoundingClientRect();
            return rect === undefined ? null : Math.max(rect.width, rect.height);
          }),
          'the line "Agenda" over the items is not drawn',
        ).toBeLessThanOrEqual(1);
        // no "Needs you" on a row (the filter says it); the topic is quiet words in the row's one line, beside the answer
        expect(await page.$$eval('[data-row-state]', nodes => nodes.map(node => node.textContent))).toEqual([]);
        expect(await page.textContent('[data-ask="A1"] .fy-inbox-row__meta')).toContain('Phone file speed');
        // ONE row is about 70 px on a phone and at most 64 px with a mouse (1280 and wider: the answer and the dots stand at its right end in the same
        // line; only the paddings are smaller, never the letters), and a press in its MIDDLE opens it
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
        const most = width >= 1280 ? 64 : 84;
        expect(box?.height ?? 999, `a row is at most ${most} px high: ${box?.parts}`).toBeLessThanOrEqual(most);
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
        // the group stands above the agenda's first row (the line "Agenda" between them is out of sight and holds no place)
        const order = await page.evaluate(() => {
          const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1;
          return [top('[data-place-group="requests"]'), top('[data-ask="A1"]')];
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
        // The "…" and the answer of a Request stand in one line with those of an item (to the pixel), and the group takes nothing from the list's width.
        const edges = await page.evaluate(() => {
          const right = (selector: string): number =>
            Math.round(document.querySelector(selector)?.getBoundingClientRect().right ?? -1);
          return {
            dots: [
              right('[data-place-group="requests"] .fy-ask-row__more'),
              right('[data-ask="A6"] .fy-ask-row__more'),
            ],
            answer: [right('[data-request-open]'), right('[data-ask="A6"] [data-row-answer]')],
            rows: [right('[data-place-group="requests"] .fy-request-row'), right('[data-ask="A6"]')],
          };
        });
        expect(
          Math.abs(edges.dots[0]! - edges.dots[1]!),
          `the dots are in one line: ${JSON.stringify(edges)}`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(edges.answer[0]! - edges.answer[1]!),
          `the answers are in one line: ${JSON.stringify(edges)}`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(edges.rows[0]! - edges.rows[1]!),
          `the rows are as wide as the items: ${JSON.stringify(edges)}`,
        ).toBeLessThanOrEqual(1);
        await settled(page);
        await run.shot(page, `inbox-${look}-${width}-${mode}`);
        // The Requests belong to Needs you: under Updates, Later and Done there is none (the number on Needs you counts them).
        for (const filter of ['updates', 'later', 'done']) {
          await page.click(`[data-inbox-filter="${filter}"]`);
          await page.waitForSelector(`[data-inbox-filter="${filter}"][aria-pressed="true"]`);
          expect(await page.$('[data-place-group="requests"]'), `no Requests group under ${filter}`).toBeNull();
        }
        await page.click('[data-inbox-filter="needs"]');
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
            over: node.querySelector<HTMLElement>('[data-row-over]')?.textContent?.toLowerCase() ?? null,
            badge: node.closest('li')?.querySelector('[data-row-state]') != null,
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
      expect(
        lines.map(line => line.over),
        'what became of each row is the last word of its quiet line',
      ).toEqual(['answered by mira', 'answered', 'answered by warden', 'answered for you', 'not needed']);
      expect(
        lines.filter(line => line.badge),
        'no sign stands before a row under Done',
      ).toEqual([]);
      expect(lines.filter(line => !line.whole || !line.oneLine || !line.inside)).toEqual([]);
      await run.shot(page, 'done-who-answered-paint-390-light');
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

for (const [width, wide, column] of [
  [390, '', 'all'],
  [1280, '', 'all'],
  [1440, '&wide=readable', 720],
  [1920, '&wide=balanced', 1200],
  [1920, '', 'all'],
  [1440, '', 'all'],
] as const)
  check(`an open item is one column, the answers in the first screen, at ${width} ${wide}`, () =>
    scene.open({ width, height: 844, scheme: 'light' }, async (page, run) => {
      await run.goto(`/?theme=watercolour-light&style=paint&item=1${wide}`);
      await page.waitForSelector('.fy-ask-choice');
      await settled(page);
      const seen = await page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          return rect === undefined
            ? undefined
            : { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width };
        };
        const order = ['about', 'background', 'links'].map(part => box(`[data-ask-part="${part}"]`));
        const [about, background, links] = order;
        const [answers, page] = [box('.fy-ask-page__answers'), box('[data-ask-page]')];
        const main = document.querySelector('.fy-main') as HTMLElement;
        const frame = getComputedStyle(main);
        const room = main.clientWidth - Number.parseFloat(frame.paddingLeft) - Number.parseFloat(frame.paddingRight);
        const words = document.querySelector('[data-ask-part="about"] .fy-ask-part__text p')?.getBoundingClientRect();
        return {
          // from the top: about, the answers, then what is looked up; all begin at one edge
          under: [about, answers, background, links].every(
            (part, at, all) => part !== undefined && (at === 0 || part.top >= (all[at - 1]?.bottom ?? Number.NaN)),
          ),
          edges: new Set([about, background, links].map(part => Math.round(part?.left ?? -1))).size,
          first: (answers?.bottom ?? 9_999) < window.innerHeight,
          more: document.querySelector('[data-brief="cut"]') !== null,
          repeated: document.querySelector('[data-ask-part="where"]') !== null,
          // the words fill the page's own width, at most 1200 px
          fullWords: Math.abs((words?.width ?? 0) - Math.min(1200, about?.width ?? 0)) <= 1,
          // the question stands whole over the answers, and words and answers end at one right edge
          // nothing behind them: they stand on the page itself, on the left edge of the words
          noGround:
            getComputedStyle(document.querySelector('.fy-ask-need') as HTMLElement).backgroundColor ===
            'rgba(0, 0, 0, 0)',
          oneLeftEdge: Math.abs((words?.left ?? 0) - (answers?.left ?? 9_999)) <= 1,
          asked: document.querySelector('.fy-ask-need__words')?.textContent,
          oneRightEdge:
            Math.abs(
              (words?.right ?? 0) - (document.querySelector('.fy-ask-need')?.getBoundingClientRect().right ?? 9_999),
            ) <= 1,
          page: Math.abs((page?.width ?? 0) - room) < 1 ? 'all' : Math.round(page?.width ?? 0),
          // a calm head, and the first real words right under it
          head: (box('.fy-ask-head')?.bottom ?? 99) - (page?.top ?? 0) <= 56,
          firstWords: (words?.top ?? 99) - (page?.top ?? 0) <= 72,
          middle: Math.abs((page?.left ?? 0) * 2 + (page?.width ?? 0) - window.innerWidth) <= 1,
          sideways: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(seen).toEqual({
        under: true,
        edges: 1,
        first: true,
        more: true,
        repeated: false,
        fullWords: true,
        asked: 'Where shall it stand this year?',
        noGround: true,
        oneLeftEdge: true,
        oneRightEdge: true,
        page: column,
        head: true,
        firstWords: true,
        middle: true,
        sideways: false,
      });
      await page.click('[data-ask-more-words]');
      expect(await page.$('[data-brief]')).toBeNull();
      await run.shot(page, `item-${width}-${wide === '' ? 'full' : wide.slice(6)}`);
      if (wide !== '') {
        await run.goto(`/?theme=watercolour-light&style=paint&place=inbox${wide}`);
        await page.waitForSelector('[data-place-group="requests"]');
        expect(
          await page.evaluate(() =>
            Math.round(document.querySelector('.fy-places')?.getBoundingClientRect().width ?? 0),
          ),
        ).toBe(column);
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
      // And the count on a filter is whole: nothing of it is cut away (the line slides sideways, it never cuts a word).
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('.fy-inbox-head__filters [data-inbox-filter]')].flatMap(tab => {
          const box = tab.getBoundingClientRect();
          const line = (tab.parentElement as HTMLElement).getBoundingClientRect();
          const inside = box.top >= line.top - 0.5 && box.bottom <= line.bottom + 0.5;
          const whole = tab.scrollWidth <= tab.clientWidth + 1;
          return inside && whole ? [] : [`${tab.getAttribute('data-inbox-filter')}: ${tab.textContent}`];
        }),
      );
      expect(cut).toEqual([]);
      expect(run.errors).toEqual([]);
    });
    // Every step runs to its end, and a failure names its step (the look and the width are in the name), never just the first one that fell.
    const settledSteps = await Promise.allSettled(checks.map(step => step.run()));
    expect(
      settledSteps.flatMap((each, at) =>
        each.status === 'fulfilled'
          ? []
          : [`${checks[at]?.name}: ${each.reason instanceof Error ? each.reason.message : String(each.reason)}`],
      ),
      'every step of the one Inbox passed',
    ).toEqual([]);
  });
});
