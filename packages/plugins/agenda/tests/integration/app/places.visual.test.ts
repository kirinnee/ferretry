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
        // "Answer quickly" stands in sight in the one line, and there is no "…" menu in the head any more (the owner, 2026-12-26)
        expect(await page.$('[data-answer-quickly]')).not.toBeNull();
        expect(await page.$('[data-agenda-more]')).toBeNull();
        expect(await page.$('[data-agenda-clear-agents-button]')).toBeNull();
        // each Request has a sign and a button of its own
        expect(await page.$$eval('[data-place-group="requests"] .fy-request-row__sign', nodes => nodes.length)).toBe(2);
        expect(await page.$$eval('[data-request-act]', nodes => nodes.map(node => node.textContent))).toEqual([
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
        expect(await page.$('[data-agenda-more]'), 'there is no "…" menu in the head').toBeNull();
        // The "…" and the answer of a Request stand in one line with those of an item (to the pixel), and the group takes nothing from the list's width.
        const edges = await page.evaluate(() => {
          const right = (selector: string): number =>
            Math.round(document.querySelector(selector)?.getBoundingClientRect().right ?? -1);
          return {
            dots: [
              right('[data-place-group="requests"] .fy-ask-row__more'),
              right('[data-ask="A6"] .fy-ask-row__more'),
            ],
            answer: [right('[data-request-act]'), right('[data-ask="A6"] [data-row-answer]')],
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
for (const width of [390, 1280])
  check(`under Done the items that were joined open from one row, whole and with their presses, at ${width}`, () =>
    scene.open({ width, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&style=paint&place=inbox&answered=1&joined=done');
      await page.waitForSelector('[data-inbox-filter="done"]');
      await page.click('[data-inbox-filter="done"]');
      await page.waitForSelector('[data-joined-items]');
      expect(await page.textContent('[data-joined-items]')).toBe('Joined into another item (2)');
      await page.click('[data-joined-items] .fy-ask-row__open');
      await page.waitForSelector('[data-joined-item="A42"]');
      await settled(page);
      const lines = await page.$$eval('[data-joined-item]', nodes =>
        nodes.map(node => {
          const box = node.getBoundingClientRect();
          return {
            inside: box.left >= 0 && box.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1,
            presses: [...node.querySelectorAll('button')].map(press => {
              const at = press.getBoundingClientRect();
              const top = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
              return at.right <= innerWidth && (top === press || press.contains(top)) ? press.textContent : 'hidden';
            }),
          };
        }),
      );
      expect(lines).toEqual([
        { inside: true, presses: ['Open ^A41', 'Undo'] },
        { inside: true, presses: ['Open ^A42', 'Undo'] },
      ]);
      await run.shot(page, `done-joined-items-${width}`);
      expect(run.errors).toEqual([]);
    }),
  );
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
        await page.waitForSelector('[data-ask="A70"] [data-row-over]');
        expect(await page.evaluate(noticesSent), 'both were on the screen, and then left').toEqual([
          ['seen', ['A70', 'A71']],
        ]);
        expect(await page.textContent('[data-ask="A70"] [data-row-over]')).toBe('seen');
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

/**
 * THE TYPED YES: the word field and the button it wakes share ONE warning edge and no fill, locked and awake, and the awake words read at 4.5:1.
 * With `FY_INBOX_SHOTS_DIR` set it photographs both states at 390 and 1280.
 */
for (const width of [390, 1280]) {
  for (const [look, mode, query] of [
    ['paint', 'dark', 'theme=watercolour-dark&style=paint'],
    ['paint', 'light', 'theme=watercolour-light&style=paint'],
    ['studio', 'dark', 'theme=studio-dark'],
  ] as const)
    check(`the typed yes has one warning edge and no fill, locked and awake, at ${width} ${look} ${mode}`, () =>
      scene.open({ width, height: 844, scheme: mode }, async (page, run) => {
        await run.goto(`/?${query}&item=2`);
        await page.waitForSelector('[data-ask-confirm-word]');
        await settled(page);
        const look1 = () =>
          page.evaluate(() => {
            const rgb = (value: string): [number, number, number, number] => {
              const found = value.match(/[\d.]+/gu)?.map(Number) ?? [0, 0, 0, 1];
              // A colour that was mixed is computed as `color(srgb 0.5 0.4 0.1)`: channels from 0 to 1, not to 255.
              const scale = value.startsWith('color(srgb') ? 255 : 1;
              return [(found[0] ?? 0) * scale, (found[1] ?? 0) * scale, (found[2] ?? 0) * scale, found[3] ?? 1];
            };
            const light = ([r, g, b]: number[]): number => {
              const f = (c: number): number => {
                const x = c / 255;
                return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
              };
              return 0.2126 * f(r ?? 0) + 0.7152 * f(g ?? 0) + 0.0722 * f(b ?? 0);
            };
            const ground = (node: Element | null): [number, number, number, number] => {
              for (let at = node; at !== null; at = at.parentElement) {
                const color = rgb(getComputedStyle(at).backgroundColor);
                if (color[3] > 0.5) return color;
              }
              return [255, 255, 255, 1];
            };
            const button = document.querySelector<HTMLElement>('[data-answer="allow"]');
            const field = document.querySelector<HTMLElement>('[data-ask-confirm-word]');
            const words = button?.querySelector<HTMLElement>('.fy-ask-choice__label') ?? button;
            const words1 = getComputedStyle(words as Element).color;
            const [a, b] = [light(rgb(getComputedStyle(words as Element).color)), light(ground(button))];
            return {
              words: words1,
              fill: button === null ? '' : getComputedStyle(button).backgroundColor,
              edge: [button, field].map(each => (each === null ? '' : getComputedStyle(each).borderTopColor)),
              ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
              disabled: (button as HTMLButtonElement | null)?.disabled === true,
            };
          });
        const locked = await look1();
        expect(locked.disabled).toBe(true);
        expect(locked.fill, 'no fill').toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)$/u);
        await page.evaluate(() => document.querySelector('[data-answer="deny"]')?.scrollIntoView({ block: 'end' }));
        await run.shot(page, `typed-yes-locked-${look}-${mode}-${width}`);
        await page.type('[data-ask-confirm-word]', 'garden-plan');
        await settled(page);
        const awake = await look1();
        expect(awake.disabled).toBe(false);
        expect(awake.edge[0], 'awake: the button and the field share one amber edge').toBe(awake.edge[1]);
        expect(
          awake.words,
          'the words of the button turn when the word is right: locked is not the colour awake',
        ).not.toBe(locked.words);
        expect(awake.edge[0]).not.toBe(locked.edge[0]);
        expect(awake.fill, 'no fill').toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)$/u);
        expect(awake.ratio, `the awake words read at 4.5:1 (${awake.ratio.toFixed(2)})`).toBeGreaterThanOrEqual(4.5);
        await page.evaluate(() => document.querySelector('[data-answer="deny"]')?.scrollIntoView({ block: 'end' }));
        await run.shot(page, `typed-yes-awake-${look}-${mode}-${width}`);
        // The field's edge must not hang on which style file comes later: put every stylesheet in the opposite order and look again.
        await page.evaluate(() => {
          const sheets = [...document.querySelectorAll('style, link[rel="stylesheet"]')];
          for (const sheet of sheets.reverse()) sheet.parentElement?.appendChild(sheet);
        });
        await settled(page);
        const reversed = await look1();
        expect(reversed.edge[1], 'the word field keeps its amber edge with the style files in the other order').toBe(
          awake.edge[1],
        );
        expect(run.errors).toEqual([]);
      }),
    );
}

/**
 * "Answer quickly" (natalie's drawing): WIDE the words and the sign in the head's one line, on a PHONE the first line of the list, 44 px, as wide as it (never both),
 * and the tabs are real tabs: a 3 px line under the chosen one, no fill, the number in a round ground.
 */
for (const [width, wide] of [
  [390, false],
  [1280, true],
] as const)
  check(
    `Answer quickly is ${wide ? 'in the head' : 'the first line of the list'} and the tabs have their line, at ${width}`,
    () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto('/?theme=watercolour-dark&style=paint&place=inbox');
        await page.waitForSelector(wide ? '[data-answer-quickly="head"]' : '[data-answer-quickly="line"]');
        await settled(page);
        const seen = await page.evaluate(() => {
          const shown = (selector: string): DOMRect | null => {
            const node = document.querySelector(selector);
            if (node === null || getComputedStyle(node).display === 'none') return null;
            return node.getBoundingClientRect();
          };
          const head = shown('.fy-inbox-head');
          const inHead = shown('[data-answer-quickly="head"]');
          const line = shown('[data-answer-quickly="line"]');
          const page = shown('.fy-inbox-row');
          const chosen = document.querySelector('.fy-inbox-head__filters .kt-tab[aria-pressed="true"]');
          const number = chosen?.querySelector('.fy-inbox-head__n');
          const style = chosen === null ? null : getComputedStyle(chosen);
          return {
            head: inHead !== null && head !== null && inHead.top >= head.top - 1 && inHead.bottom <= head.bottom + 1,
            line:
              line === null
                ? null
                : { height: Math.round(line.height), wide: page !== null && Math.abs(line.width - page.width) <= 1 },
            menu: document.querySelector('[data-agenda-more]') !== null,
            underline: style === null ? null : `${style.borderBottomWidth} ${style.backgroundColor}`,
            round: number === null || number === undefined ? null : getComputedStyle(number).borderTopLeftRadius,
          };
        });
        expect(seen.menu, 'no "…" menu in the head').toBe(false);
        expect(seen.head, 'the words stand in the head only on a wide page').toBe(wide);
        if (wide) expect(seen.line).toBeNull();
        else
          expect(seen.line, 'a phone: the first line of the list, 44 px, as wide as the page').toEqual({
            height: 44,
            wide: true,
          });
        expect(seen.underline, 'a 3 px line under the chosen tab and no fill').toBe('3px rgba(0, 0, 0, 0)');
        expect(seen.round, 'the number sits in a round ground').toBe('9px');
        expect(run.errors).toEqual([]);
      }),
  );

/**
 * THE CARDS OVER THE TABS TAKE LITTLE ROOM (owner, 28 Dec: "overview at the top, so content immediately comes afterwards", and "dont cut off with elipsis, we
 * want to read the full thing"): by room, never by a fold. The first screen of a phone is what stands between the shell's own head (header, tabs, the row of
 * arrows: 148 px, read off his picture at 390x844) and the buttons with the message box (176 px); the lines of the words under the tabs that END above that
 * line are the lines he reads at first sight. THE AIM IS EIGHT with three boxes of two lines each; this row asserts what is true today, SIX: the boxes
 * give back 77 px (the name on the line of the words, "More" at the end of them, less air), and the pick of the first answer stands on one line with its reason.
 * The rest of the room is the headings of "Now" and the row of tabs (the eye jumps by them: they stay on lines of their own), and no word is made smaller or
 * folded to get the other two. At 360x640 the window is 316 px and the boxes alone are 170: no line of the words is in sight without one roll (known).
 */
const FIRST_SIGHT = { above: 148, below: 176 };
const LINES_AT_FIRST_SIGHT = 6;
check(
  'three cards of two lines leave at least six lines of the words in the first screen of a phone, nothing cut, a 44 px press for More',
  () =>
    scene.open({ width: 390, height: 844, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&item=5');
      await page.waitForSelector('[data-item-overview]');
      await settled(page);
      const seen = await page.evaluate(({ above, below }) => {
        const limit = window.innerHeight - above - below;
        const spans: { top: number; bottom: number }[] = [];
        for (const block of document.querySelectorAll('[role="tabpanel"] p, [role="tabpanel"] li')) {
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            if ((node.textContent ?? '').trim() === '') continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const rect of range.getClientRects())
              if (rect.height > 0) spans.push({ top: rect.top, bottom: rect.bottom });
          }
        }
        spans.sort((a, b) => a.top - b.top);
        const lines: { top: number; bottom: number }[] = [];
        for (const span of spans) {
          const last = lines[lines.length - 1];
          if (last !== undefined && span.top < last.bottom - 3) last.bottom = Math.max(last.bottom, span.bottom);
          else lines.push({ ...span });
        }
        const cards = [...document.querySelectorAll<HTMLElement>('[data-item-card]')].map(card => ({
          name: card.getAttribute('data-item-card'),
          lines: Math.round(card.getBoundingClientRect().height),
          // the words end inside the card (the press area of More reaches past it and is no part of the words)
          cut: [...card.querySelectorAll('p')].some(
            each => each.getBoundingClientRect().bottom > card.getBoundingClientRect().bottom + 0.5,
          ),
          size: Math.round(Number.parseFloat(getComputedStyle(card.querySelector('p') as Element).fontSize)),
          nameOnLine: (() => {
            const name = card.querySelector('.fy-item-card__name')?.getBoundingClientRect();
            const first = card.querySelector('p')?.getClientRects()[0];
            return name !== undefined && first !== undefined && name.top < first.bottom && name.bottom > first.top;
          })(),
        }));
        const more = document.querySelector('[data-item-card-more]');
        const box = more?.getBoundingClientRect();
        const hit = (dy: number): boolean =>
          box !== undefined &&
          document
            .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2 + dy)
            ?.closest('[data-item-card-more]') === more;
        return {
          limit,
          seen: lines.filter(line => line.bottom <= limit).length,
          cards,
          moreAtEnd: box !== undefined && box.height < 30,
          press: { up: hit(-12), farUp: hit(-21), down: hit(21) },
        };
      }, FIRST_SIGHT);
      expect(
        seen.seen,
        `lines of the words seen at first sight (the window is ${seen.limit} px of the page)`,
      ).toBeGreaterThanOrEqual(LINES_AT_FIRST_SIGHT);
      expect(
        seen.cards.map(card => [card.name, card.cut, card.size, card.nameOnLine]),
        'whole, 15 px, the name on the line of the words',
      ).toEqual([
        ['Context', false, 15, true],
        ['Where we are', false, 15, true],
        ['What I need from you', false, 15, true],
      ]);
      expect(
        seen.cards.every(card => card.lines <= 60),
        'three boxes of two lines each',
      ).toBe(true);
      expect(seen.moreAtEnd, '"More" ends the words, on their line').toBe(true);
      expect(
        seen.press,
        'a press 12 px above and 21 px below its middle is on "More"; 21 px above it is the line over it, not "More" (44 px: 4 up, the rest down)',
      ).toEqual({
        up: true,
        farUp: false,
        down: true,
      });
      expect(run.errors).toEqual([]);
    }),
);

/**
 * A NOTICE IS NEVER FOLDED (owner, 28 Dec: "keep it there, and dont cut off with elipsis, we want to read the full thing"): "What this is about" and
 * "Context" of a notice (a program's item whose only answer is Got it, no tabs) show all their words, never a max height and never a More, however long: the page
 * rolls, and its Got it stays at the foot of the window, in the flow at the end, so the last line is never under it.
 */
for (const [width, height, rows, need] of [
  [390, 844, 0],
  [1280, 800, 0],
  [390, 844, 60],
  [390, 600, 60],
  [1280, 800, 60],
  [390, 420, 60],
  [390, 420, 60, 'need'],
] as const)
  check(
    `a notice is never folded, and its Got it stays in sight, at ${width}x${height}${rows > 0 ? ` with ${rows} rows of words` : ''}${need === 'need' ? ' and words of what to do' : ''}`,
    () =>
      scene.open({ width, height, scheme: 'light' }, async (page, run) => {
        await run.goto(
          `/?theme=studio-light&item=6${rows > 0 ? `&wall=${rows}` : ''}${need === 'need' ? '&need=1' : ''}`,
        );
        await page.waitForSelector(need === 'need' ? '[data-ask-notice]' : '[data-ask-part="about"]');
        await page.waitForSelector('[data-ask-notice] section[data-ask-answers] button');
        await settled(page);
        const seen = await page.evaluate(() => {
          const parts = ['about', 'background'].map(part => {
            const box = document.querySelector(`[data-ask-part="${part}"]`);
            const text = box?.querySelector<HTMLElement>('.fy-ask-part__text');
            return {
              part,
              there: text !== null && text !== undefined,
              folded:
                text === null || text === undefined
                  ? null
                  : text.hasAttribute('data-brief') || text.scrollHeight > text.clientHeight + 1,
              more: box?.querySelector('[data-ask-more-words]') !== null,
            };
          });
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet') as HTMLElement;
          const got = document.querySelector('[data-ask-notice] section[data-ask-answers] button') as HTMLElement;
          const inSight = (): boolean => {
            const box = got.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= window.innerHeight + 0.5;
          };
          const lastLine = (): number => {
            const last = [...document.querySelectorAll('[data-ask-part="background"] p')].pop() as HTMLElement;
            const rects = last.getClientRects();
            return rects[rects.length - 1]?.bottom ?? Number.NaN;
          };
          // the foot (Got it and what stands with it) never takes more than half of the window
          const foot = (got.closest('section') as HTMLElement).getBoundingClientRect().height;
          const start = inSight();
          sheet.scrollTop = Math.floor((sheet.scrollHeight - sheet.clientHeight) / 2);
          const middle = inSight();
          sheet.scrollTop = sheet.scrollHeight;
          const end = inSight();
          const clear = lastLine() <= got.getBoundingClientRect().top + 0.5;
          return {
            parts,
            foot,
            high: window.innerHeight,
            start,
            middle,
            end,
            clear,
            rolls: sheet.scrollHeight > sheet.clientHeight + 1,
          };
        });
        // With words of what to do the boxes stand as the program's words; there only the foot and the reach of Got it are looked at.
        if (need !== 'need') {
          expect(
            seen.parts.every(each => each.there),
            'both boxes are drawn',
          ).toBe(true);
          expect(
            seen.parts.map(each => [each.part, each.folded, each.more]),
            'no max height, no More, however long',
          ).toEqual([
            ['about', false, false],
            ['background', false, false],
          ]);
        }
        expect(
          [seen.start, seen.middle, seen.end],
          'Got it is in sight at the start, in the middle and at the end',
        ).toEqual([true, true, true]);
        expect(
          seen.foot <= seen.high / 2,
          `the foot takes at most half of the window (${seen.foot} of ${seen.high})`,
        ).toBe(true);
        expect(seen.clear, 'the last line of the words is free: not under Got it').toBe(true);
        if (rows > 0) expect(seen.rolls, 'a long notice rolls').toBe(true);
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
      await page.waitForSelector('.fy-dock-answer');
      await settled(page);
      const seen = await page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          return rect === undefined
            ? undefined
            : { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width };
        };
        const now = box('.fy-now-text');
        const [does, after] = [box('[data-now-part="answers"]'), box('[data-now-part="after"]')];
        const links = box('[data-item-below-fold="links"]');
        const [answers, page] = [box('[data-dock-place="answers"]'), box('[data-ask-page]')];
        const main = document.querySelector('.fy-main') as HTMLElement;
        const frame = getComputedStyle(main);
        const room = main.clientWidth - Number.parseFloat(frame.paddingLeft) - Number.parseFloat(frame.paddingRight);
        const words = document.querySelector('.fy-now-text p')?.getBoundingClientRect();
        return {
          // from the top: its words, what each answer does, what follows, then what is looked up; all begin at one edge
          under: [now, does, after, links].every(
            (part, at, all) => part !== undefined && (at === 0 || part.top >= (all[at - 1]?.bottom ?? Number.NaN)),
          ),
          edges: new Set([now, does, after, links].map(part => Math.round(part?.left ?? -1))).size,
          // the answers are always in sight, at the bottom of the page
          first: (answers?.bottom ?? 9_999) <= window.innerHeight && (answers?.top ?? 0) > window.innerHeight - 200,
          repeated: document.querySelector('[data-item-card="Where we are"]') !== null,
          fullWords: (words?.width ?? 0) > 0 && (words?.right ?? 0) <= (page ? page.left + page.width : 0) + 1,
          page: Math.abs((page?.width ?? 0) - room) < 1 ? 'all' : Math.round(page?.width ?? 0),
          // a calm head, then the row of tabs, and the first real words right under it. On a phone the number stands beside the title, so a title that
          // fills two lines without it may take a third, if the words then begin no lower than under a line for the number.
          ...(() => {
            const bottom = () => (box('.fy-ask-head')?.bottom ?? 99) - (page?.top ?? 0);
            const first = () => document.querySelector('.fy-now-text p')?.getBoundingClientRect().top ?? 999;
            const now = { head: bottom(), first: first() };
            const old = document.createElement('style');
            old.textContent =
              '.fy-ask-sheet > .fy-ask-state { display: flex !important } .fy-ask-page__title > :not(.fy-ask-head__heading) { display: none !important }';
            const phone = window.innerWidth < 560;
            if (phone) document.head.append(old);
            const words = document.querySelector('.fy-ask-head__words') as HTMLElement;
            const lines = Math.round(
              words.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(words).lineHeight),
            );
            const before = first();
            old.remove();
            // The small line under the head: with a ferret's name in it, or with nothing but the press "Open the new item", it is seen, and the number stands once.
            const line = document.querySelector('.fy-ask-state') as HTMLElement;
            const seenOnce = (tag: 'p' | 'button'): boolean => {
              const part = document.createElement(tag);
              part.className = tag === 'p' ? 'fy-ask-page__meta' : 'kt-btn';
              part.textContent = 'Willow';
              line.append(part);
              const shown = part.getBoundingClientRect().height > 0;
              const numbers = [
                ...document.querySelectorAll(
                  '.fy-ask-state__number, .fy-ask-page__title > :not(.fy-ask-head__heading)',
                ),
              ].filter(each => each.getBoundingClientRect().height > 0).length;
              part.remove();
              return shown && numbers === 1;
            };
            return {
              head: now.head <= (phone && lines >= 2 ? 70 : 56),
              noLower: now.first <= before + 1,
              lineWithName: seenOnce('p'),
              lineWithPress: seenOnce('button'),
            };
          })(),
          firstWords:
            (document.querySelector('.fy-now-text p')?.getBoundingClientRect().top ?? 999) - (page?.top ?? 0) <= 180,
          middle: Math.abs((page?.left ?? 0) * 2 + (page?.width ?? 0) - window.innerWidth) <= 1,
          sideways: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(seen).toEqual({
        under: true,
        edges: 1,
        first: true,
        repeated: false,
        fullWords: true,
        page: column,
        head: true,
        noLower: true,
        lineWithName: true,
        lineWithPress: true,
        firstWords: true,
        middle: true,
        sideways: false,
      });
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

/**
 * A TOPIC'S DECISIONS TAB AND ITS "WHAT CHANGED" LINE (point 8): air between the parts (18 px, 14 on a phone and in a narrow panel: the PAGE'S
 * own width, never the window's), a calm card for each decision, its answers in equal parts 44 px high and filled alike with "My pick" as a badge on
 * the edge and no second fill, and a quiet line that folds open. The numbers are the drawing's (`draw.css`, "8. THE TOPIC").
 */
const topicLook = (page: import('playwright-core').Page) =>
  page.evaluate(() => {
    const px = (value: string): number => Number.parseFloat(value);
    const box = (node: Element) => node.getBoundingClientRect();
    const page = getComputedStyle(document.querySelector('.fy-topic') as Element);
    const cards = [...document.querySelectorAll<HTMLElement>('.fy-topic__decision')];
    const card = getComputedStyle(cards[0] as Element);
    const answers = [...(cards[0] as HTMLElement).querySelectorAll<HTMLElement>('.fy-topic__answers .kt-btn')];
    const rects = answers.map(each => box(each));
    const fills = answers.map(each => getComputedStyle(each).backgroundColor);
    const pick = answers.find(each => each.hasAttribute('data-recommended')) as HTMLElement;
    const badgeBox = pick.querySelector('.fy-topic__pick') as HTMLElement;
    const badge = getComputedStyle(badgeBox);
    const line = document.querySelector<HTMLElement>('[data-what-changed] button') as HTMLElement;
    const lineStyle = getComputedStyle(line);
    return {
      gap: px(page.rowGap),
      padding: [px(page.paddingTop), px(page.paddingRight)],
      cardPadding: px(card.paddingTop),
      cardGap: Math.round(box(cards[1] as Element).top - box(cards[0] as Element).bottom),
      count: answers.length,
      heights: rects.map(each => Math.round(each.height)),
      widths: rects.map(each => each.width),
      sameRow: new Set(rects.map(each => Math.round(each.top))).size === 1,
      fills: [...new Set(fills)],
      answerFont: Number.parseFloat(getComputedStyle(answers[0] as Element).fontSize),
      badge: { text: badgeBox.textContent, above: box(badgeBox).top < box(pick).top - 4 },
      badgeFill: badge.backgroundColor,
      later: (() => {
        const clock = cards[0]?.querySelector<HTMLElement>('[data-decision-later]');
        return clock == null
          ? null
          : {
              label: clock.getAttribute('aria-label'),
              w: Math.round(box(clock).width),
              h: Math.round(box(clock).height),
              inRow: clock.closest('.fy-topic__answers') !== null,
            };
      })(),
      stackGap: rects.length < 2 ? 0 : Math.round((rects[1] as DOMRect).top - (rects[0] as DOMRect).bottom),
      lineHeight: Math.round(box(line).height),
      lineFont: px(lineStyle.fontSize),
      lineBorder: px(lineStyle.borderTopWidth),
      lineText: line.textContent,
      expanded: line.getAttribute('aria-expanded'),
      sideways: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
const topicQuery = 'theme=watercolour-dark&style=paint&topic=1';
for (const [width, panel, gap, padding, stacked] of [
  [390, '', 14, [14, 14], true],
  [1280, '', 18, [20, 24], false],
  [1280, '&panel=1', 14, [14, 14], true],
] as const)
  check(
    `a topic's Decisions tab has its air and calm cards at ${width}${panel === '' ? '' : ' in a 400 px panel'}`,
    () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto(`/?${topicQuery}${panel}`);
        await page
          .waitForSelector('.fy-topic__decision .fy-topic__answers .kt-btn', { timeout: 15_000 })
          .catch(async () => {
            throw new Error(
              `the topic drew no answers: ${(await page.textContent('body'))?.slice(0, 500)} ${run.errors.join(' | ')}`,
            );
          });
        await page.waitForSelector('[data-what-changed] button');
        await settled(page);
        const look = await topicLook(page);
        expect(look.gap, 'the parts are this far apart').toBe(gap);
        expect(look.padding, 'the room round the page').toEqual([...padding]);
        expect(look.cardPadding, 'inside a card').toBe(stacked ? 14 : 16);
        expect(look.cardGap, 'between two cards').toBe(14);
        expect(look.count).toBe(3);
        expect(Math.min(...look.heights), 'every answer is at least 44 px').toBeGreaterThanOrEqual(44);
        expect(Math.max(...look.widths) - Math.min(...look.widths), 'equal parts').toBeLessThanOrEqual(1);
        expect(look.sameRow, 'side by side, or each on its own line when they do not fit').toBe(!stacked);
        expect(look.later, 'Later is a small clock of 44 px, named, outside the answers').toEqual({
          label: 'Later',
          w: 44,
          h: 44,
          inRow: false,
        });
        if (stacked) expect(look.stackGap, 'under each other, 11 px between').toBe(11);
        expect(look.answerFont, 'the words of an answer are 15 px').toBeGreaterThanOrEqual(15);
        expect(look.fills, 'all filled alike: the pick is a badge, not another fill').toHaveLength(1);
        expect(look.badge.text).toBe('My pick');
        expect(look.badge.above, 'the badge sits on the upper edge').toBe(true);
        expect(look.lineBorder, 'What changed has no border').toBe(0);
        expect(look.lineFont).toBe(13);
        expect(look.lineHeight, 'a finger fits').toBeGreaterThanOrEqual(44);
        expect(look.lineText).toMatch(/^What changed since /u);
        expect(look.expanded, 'closed at first').toBe('false');
        // a keyboard finds it, and it says so when it opens
        await page.focus('[data-what-changed] button');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#changes-A40:not([hidden]) .fy-changes__empty');
        expect(await page.getAttribute('[data-what-changed] button', 'aria-expanded')).toBe('true');
        await settled(page);
        await run.shot(page, `topic-decisions-${width}${panel === '' ? '' : '-panel'}-dark`);
        if (width === 390) {
          await page.setViewportSize({ width: 344, height: 844 });
          await settled(page);
          expect((await topicLook(page)).sideways, 'nothing scrolls sideways at 344').toBe(false);
        }
        expect(run.errors).toEqual([]);
      }),
  );

/** Answers that cannot be read are the worst fault of a decision: twelve of 120 characters, and three of which one is long, stand under each other and whole. */
check(
  'a topic card with many or long answers: under each other, whole, none over another, no badge on a single one, at 1280',
  () =>
    scene.open({ width: 1280, height: 844, scheme: 'dark' }, async (page, run) => {
      await run.goto(`/?${topicQuery}&long=1`);
      await page.waitForSelector('[data-agenda="A73"] .fy-topic__answers .kt-btn', { timeout: 15_000 });
      for (const id of ['A71', 'A74', 'A75'])
        await page.waitForSelector(`[data-agenda="${id}"] .fy-topic__answers .kt-btn`, { timeout: 15_000 });
      await settled(page);
      const cards = await page.evaluate(() =>
        ['A71', 'A73', 'A74', 'A75'].map(id => {
          const card = document.querySelector(`[data-agenda="${id}"]`) as HTMLElement;
          const answers = [...card.querySelectorAll<HTMLElement>('.fy-topic__answers .kt-btn')];
          const rects = answers.map(each => each.getBoundingClientRect());
          const labels = answers.map(each => each.querySelector<HTMLElement>('.fy-topic__answer-label') as HTMLElement);
          return {
            id,
            count: answers.length,
            under: rects.every((rect, at) => at === 0 || rect.top >= (rects[at - 1] as DOMRect).bottom - 0.5),
            inside: rects.every(rect => rect.right <= card.getBoundingClientRect().right + 0.5 && rect.width > 100),
            whole: labels.every(label => label.scrollHeight <= label.clientHeight + 1),
            picks: card.querySelectorAll('.fy-topic__pick').length,
          };
        }),
      );
      const by = Object.fromEntries(cards.map(card => [card.id, card]));
      expect(by.A73, 'twelve long answers').toMatchObject({
        count: 12,
        under: true,
        inside: true,
        whole: true,
        picks: 1,
      });
      expect(by.A74, 'three answers of which one is long').toMatchObject({
        count: 3,
        under: true,
        inside: true,
        whole: true,
      });
      expect(by.A75, 'a single answer has no "My pick"').toMatchObject({ count: 1, picks: 0 });
      expect(by.A71?.picks, 'side by side there is still one badge').toBe(1);
      await run.shot(page, 'topic-decisions-long-1280-dark');
      expect(run.errors).toEqual([]);
    }),
);

// An item reads from the top: title, one to three cards, the tabs, and "Now" at once (the owner, 2026-12-28); the answers at the bottom of the page, also in an
// item of before with a very long wish (`item=3`), and the lines to look things up in stand folded UNDER all of it.
for (const [width, big, item] of [
  [390, false, 4],
  [344, false, 4],
  [390, true, 4],
  [1280, false, 4],
  [390, false, 3],
  [1280, false, 3],
] as const)
  check(
    `${item === 4 ? 'an item of today' : 'an item of before'}: the content comes at once, the rest is folded under it, at ${width}${big ? ' with a big text size' : ''}`,
    () =>
      scene.open({ width, height: 844, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?theme=watercolour-light&style=paint&item=${item}`);
        await page.waitForSelector('.fy-dock-answer');
        if (big) await page.evaluate(() => document.documentElement.style.setProperty('font-size', '22px'));
        await settled(page);
        const seen = await page.evaluate(() => {
          const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          // An item that has only "Now" draws no row of tabs.
          const tablist = document.querySelector('[data-item-tab]') === null ? [] : ['[role="tablist"]'];
          const now = '[data-now-part="update"]';
          const order = [
            ...['.fy-ask-head', '[data-item-overview]', ...tablist, now],
            ...['[data-now-part="answers"]', '[data-now-part="after"]', '[data-item-below]'],
          ].map(rect);
          const cards = [...document.querySelectorAll<HTMLElement>('[data-item-card]')];
          const answers = rect('[data-dock-place="answers"]');
          return {
            order: order.every((part, at) => part !== undefined && part.top >= (order[at - 1]?.bottom ?? part.top) - 1),
            // From the top of the page to the first word of the content.
            content: Math.round((rect(now)?.top ?? 9_999) - (rect('[data-ask-page]')?.top ?? 0)),
            // The answers stand at the bottom of the page, in sight whatever is read.
            bottom: (answers?.bottom ?? 9_999) <= window.innerHeight && (answers?.top ?? 0) > window.innerHeight - 200,
            cards: cards.map(card => card.dataset.itemCard),
            // No card is cut, and none stands in another.
            cut: cards.some(card =>
              [card, ...card.querySelectorAll<HTMLElement>('*')].some(
                each => each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).display !== 'inline',
              ),
            ),
            nested:
              document.querySelector('[data-item-card] [data-item-card], [data-item-card] [data-answer]') !== null,
            colours: new Set(cards.map(card => getComputedStyle(card).backgroundColor)).size,
            tabs: [...document.querySelectorAll('[data-item-tab]')].map(tab => tab.getAttribute('data-item-tab')),
            folds: [...document.querySelectorAll('[data-item-below-toggle]')].map(fold => [
              fold.closest('[data-item-below-fold]')?.getAttribute('data-item-below-fold'),
              fold.getAttribute('aria-expanded'),
              fold.getBoundingClientRect().height >= 44,
            ]),
            all: document.querySelector('[data-now-all]') !== null,
            sideways: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        await run.shot(page, `item-${item}-${width}${big ? '-big' : ''}`);
        expect(seen).toMatchObject({
          order: true,
          tabs: item === 4 ? ['item:now', 'numbers', 'spec'] : [],
          bottom: true,
          cards: item === 4 ? ['You wanted', 'Now', 'What I need from you'] : ['Where we are', 'What I need from you'],
          cut: false,
          nested: false,
          colours: item === 4 ? 3 : 2,
          folds:
            item === 4
              ? [
                  ['tasks', 'false', true],
                  ['links', 'false', true],
                  ['history', 'false', true],
                ]
              : [['links', 'false', true]],
          // Only the item of before is long enough to be folded, and only on a phone.
          all: item === 3 && width === 390,
          sideways: false,
        });
        if (!big) expect(seen.content, 'the content begins near the top').toBeLessThanOrEqual(width < 640 ? 390 : 330);
        if (item === 4) {
          await page.click('[data-item-below-fold="history"] button');
          await page.waitForSelector('[data-item-talk-entry]');
          expect(await page.locator('[data-item-talk-entry]').count()).toBe(3);
        }
        expect(run.errors).toEqual([]);
      }),
  );

// With no ferret's name the small line is there for the sleep alone, and goes with it.
for (const width of [390, 1280])
  check(`an item that sleeps says until when and can be brought back, at ${width}`, () =>
    scene.open({ width, height: 844, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&style=paint&item=1&asleep=1');
      await page.waitForSelector('.fy-dock-answer');
      await settled(page);
      const look = await page.evaluate(() => {
        const inSight = (selector: string): boolean => {
          const part = document.querySelector(selector);
          const rect = part?.getBoundingClientRect();
          if (part == null || rect === undefined || rect.height === 0 || rect.right > window.innerWidth) return false;
          const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return top !== null && (part.contains(top) || top.contains(part));
        };
        return {
          names: document.querySelectorAll('.fy-ask-state > [data-ask-ferret]').length,
          words: inSight('[data-ask-sleeps] .fy-ask-page__meta'),
          button: inSight('[data-ask-bring-back]'),
          numbers: [
            ...document.querySelectorAll('.fy-ask-state__number, .fy-ask-page__title > :not(.fy-ask-head__heading)'),
          ].filter(each => each.getBoundingClientRect().height > 0).length,
          sideways: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(look).toEqual({ names: 0, words: true, button: true, numbers: 1, sideways: false });
      await run.shot(page, `item-asleep-${width}`);
      await page.click('[data-ask-bring-back]');
      await page.waitForSelector('[data-ask-sleeps]', { state: 'detached' });
      const line = await page.evaluate(() => document.querySelector('.fy-ask-state')?.getBoundingClientRect().height);
      expect(line, 'awake: no empty line is left').toBe(0);
      expect(run.errors).toEqual([]);
    }),
  );

for (const [width, joined] of [
  [390, 'into'],
  [1280, 'into'],
  [390, 'beside'],
] as const)
  check(`an item that was joined (${joined}) says so in sight, with its presses, at ${width}`, () =>
    scene.open({ width, height: 844, scheme: 'light' }, async (page, run) => {
      await run.goto(`/?theme=watercolour-light&style=paint&item=1&joined=${joined}`);
      await page.waitForSelector('[data-ask-joined]');
      await settled(page);
      const look = await page.evaluate(() => {
        const inSight = (selector: string): boolean => {
          const part = document.querySelector(selector);
          const rect = part?.getBoundingClientRect();
          if (part == null || rect === undefined || rect.height === 0 || rect.right > window.innerWidth) return false;
          const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return top !== null && (part.contains(top) || top.contains(part));
        };
        return {
          line: inSight('[data-ask-joined] p'),
          open: inSight('[data-ask-joined-open="A3"]'),
          undo: inSight('[data-ask-joined-undo]'),
          words: document.querySelector('[data-ask-joined] p')?.textContent,
        };
      });
      expect(look).toEqual({
        line: true,
        open: true,
        undo: joined === 'into',
        words: joined === 'into' ? 'Joined into ^A3. What you write here goes there.' : 'Goes together with ^A3',
      });
      await run.shot(page, `item-joined-${joined}-${width}`);
      expect(run.errors).toEqual([]);
    }),
  );

for (const [width, mode] of [
  [390, 'light'],
  [390, 'dark'],
  [1280, 'light'],
  [1280, 'dark'],
] as const)
  check(
    `what other ferrets brought stands over the answers, whole and in sight, and a press shows it, at ${width} ${mode}`,
    () =>
      scene.open({ width, height: 844, scheme: mode }, async (page, run) => {
        await run.goto(`/?theme=watercolour-${mode}&style=paint&item=3&joined=tabs`);
        await page.waitForSelector('[data-also-here]');
        await settled(page);
        const look = () =>
          page.evaluate(() => {
            const lines = [...document.querySelectorAll<HTMLElement>('[data-also-here]')];
            const answer = document.querySelector('[data-answer]')?.getBoundingClientRect();
            return {
              words: lines.map(line => line.innerText.trim()),
              whole: lines.every(
                line => line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight,
              ),
              seen: lines.every(line => {
                const rect = line.getBoundingClientRect();
                const ends = [rect.top + 6, rect.bottom - 6].map(y => document.elementFromPoint(rect.left + 12, y));
                return ends.every(at => at !== null && line.contains(at));
              }),
              over: lines.every(line => line.getBoundingClientRect().bottom <= (answer?.top ?? 0)),
              tall: lines.every(line => line.getBoundingClientRect().height >= (innerWidth < 600 ? 44 : 24)),
              wide: document.documentElement.scrollWidth <= innerWidth,
            };
          });
        const stands = {
          words: [
            'Also here: Which light for the pond?',
            'Also here: Which chairs do we put round the long table under the old apple trees this year?',
          ],
          whole: true,
          seen: true,
          over: true,
          tall: true,
          wide: true,
        };
        expect(await look()).toEqual(stands);
        await run.shot(page, `item-also-here-${width}-${mode}`);
        await page.click('[data-also-here="from-a12"]');
        await settled(page);
        expect(await page.textContent('[role="tab"][aria-selected="true"]')).toContain('^A12');
        // What was pressed for is in sight: the first words of the tab stand between the head and the lines.
        await run.shot(page, `item-also-here-open-${width}-${mode}`);
        const at = await page.evaluate(() => {
          const drawn = (part: string) =>
            [...document.querySelectorAll(part)].find(at => at.getClientRects().length > 0);
          const top = (part: string) => Math.round(drawn(part)?.getBoundingClientRect().top ?? -1);
          return {
            head: Math.round(document.querySelector('.fy-ask-head')?.getBoundingClientRect().bottom ?? -1),
            tabs: top('[role="tablist"]'),
            words: top('.fy-item__panel p'),
            line: top('[data-also-here]'),
          };
        });
        expect(at.words, JSON.stringify(at)).toBeGreaterThan(at.head);
        expect(at.words + 20, JSON.stringify(at)).toBeLessThan(at.line);
        expect(await look()).toEqual(stands);
        expect(run.errors).toEqual([]);
      }),
  );

check(
  'on a low screen the first line stands alone and counts the others, and the item keeps room to read, at 390x420',
  () =>
    scene.open({ width: 390, height: 420, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&style=paint&item=3&joined=tabs');
      await page.waitForSelector('[data-also-here]');
      await settled(page);
      const look = await page.evaluate(() => {
        const drawn = [...document.querySelectorAll<HTMLElement>('[data-also-here]')].filter(
          line => line.getClientRects().length > 0,
        );
        const box = (part: string) => document.querySelector(part)?.getBoundingClientRect();
        const first = drawn[0]?.getBoundingClientRect();
        return {
          words: drawn.map(line => line.innerText.trim()),
          toRead: (first?.top ?? 0) - (box('.fy-ask-head')?.bottom ?? 0),
          over: (first?.bottom ?? 0) <= (box('[data-answer]')?.top ?? 0),
        };
      });
      expect(look.words).toEqual(['Also here: Which light for the pond? and 1 more']);
      expect(look.over).toBe(true);
      expect(look.toRead).toBeGreaterThan(120);
      await run.shot(page, 'item-also-here-390x420');
      await page.click('[data-also-here]');
      await settled(page);
      expect(await page.textContent('[role="tab"][aria-selected="true"]')).toContain('^A5');
      expect(run.errors).toEqual([]);
    }),
);

// A wide page reads the answers, what is needed and the grey lines at the sizes lizzette named; a phone keeps its own.
check('the sizes of a wide page: 15 px words on the cards and in "Now", 14 px names, the badge 13, at 1280', () =>
  scene.open({ width: 1280, height: 844, scheme: 'light' }, async (page, run) => {
    await run.goto('/?theme=watercolour-light&style=paint&item=3');
    await page.waitForSelector('.fy-dock-answer');
    await settled(page);
    const size = await page.evaluate(() => {
      const of = (selector: string) => {
        const element = document.querySelector(selector);
        return element === null ? null : Math.round(Number.parseFloat(getComputedStyle(element).fontSize));
      };
      return {
        card: of('[data-item-card] p'),
        name: of('.fy-item-card__name'),
        now: of('.fy-now-text p'),
        part: of('.fy-now-part__name'),
        detail: of('.fy-ask-choice__detail'),
        mark: of('.fy-ask-choice__mark'),
      };
    });
    expect(size).toEqual({ card: 15, name: 14, now: 15, part: 14, detail: 15, mark: 13 });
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
