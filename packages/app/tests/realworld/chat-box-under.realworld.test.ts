/**
 * J11, THE MESSAGE BOX ON A PHONE, measured in a real browser over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe"): the text takes
 * the whole width on top and ALL the buttons stand in ONE row under it (attach and the mic at the left, Interrupt & send and Send at the
 * right), also while the box is empty. Nothing switches while typing: the text element is the same, focus and cursor stay, and the box
 * grows only by the lines of text. It holds with five buttons (`?busy=zoe`: a ferret at work) and in a folded cover's 344 px. The big screen
 * keeps its one row. Set FY_BOXUNDER_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'BOXUNDER',
});

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Read {
  readonly row: Box;
  readonly field: Box;
  readonly buttons: readonly Box[];
  readonly sameNode: boolean;
  readonly focused: boolean;
  readonly cursor: number;
  readonly length: number;
}

const read = (page: Page): Promise<Read> =>
  page.evaluate((): Read => {
    const form = document.querySelector('.fy-composer');
    const row = form?.querySelector('.fy-composer-row');
    const field = form?.querySelector<HTMLElement>('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
    if (row === null || row === undefined || field === null || field === undefined) throw new Error('no message box');
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return {
      row: box(row),
      field: box(field),
      buttons: [...row.querySelectorAll<HTMLElement>('button')]
        .filter(b => b.getBoundingClientRect().width > 0)
        .map(box),
      sameNode: field.dataset.mark === 'kept',
      focused: document.activeElement === field,
      cursor: field instanceof HTMLTextAreaElement ? field.selectionStart : (window.getSelection()?.anchorOffset ?? 0),
      length: field instanceof HTMLTextAreaElement ? field.value.length : (field.textContent ?? '').length,
    };
  });

const CELLS = [
  { name: '390', width: 390, height: 844, busy: false },
  { name: '390-busy', width: 390, height: 844, busy: true },
  { name: '344-busy', width: 344, height: 800, busy: true },
] as const;
const THREE_LINES =
  'First a sentence that is long enough to need a line of its own on a phone, and then a second one that is just as long as the first, so that three lines are reached.';

describe('the message box on a phone: the buttons stand under the text (J11)', () => {
  for (const cell of CELLS)
    it(`${cell.name}: empty, one line and three lines all have the text on top and every button in one row under it`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'dark' }, async (page, run) => {
        await run.goto(
          `/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark${cell.busy ? '&busy=zoe' : ''}`,
        );
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const field = page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
        await field.evaluate(node => {
          (node as HTMLElement).dataset.mark = 'kept';
        });

        const check = (state: string, r: Read, rowBefore?: Read): void => {
          expect(r.buttons.length, `${state}: buttons`).toBeGreaterThanOrEqual(cell.busy ? 5 : 3);
          // The text is on top over the whole width; every button is under it, in ONE row.
          expect(r.field.w, `${state}: the text has the whole width`).toBeGreaterThan(r.row.w * 0.85);
          expect(
            r.buttons.every(b => b.y >= r.field.y + r.field.h - 2),
            `${state}: every button is under the text`,
          ).toBe(true);
          expect(new Set(r.buttons.map(b => Math.round(b.y))).size, `${state}: one row of buttons`).toBe(1);
          for (const b of r.buttons) {
            expect(b.x, `${state}: inside at the left`).toBeGreaterThanOrEqual(r.row.x);
            expect(b.x + b.w, `${state}: inside at the right`).toBeLessThanOrEqual(r.row.x + r.row.w + 0.5);
            expect(b.h, `${state}: a finger-sized target`).toBeGreaterThanOrEqual(36);
          }
          if (rowBefore !== undefined) {
            // Same places left and right, whatever is typed.
            expect(
              Math.abs(Math.min(...r.buttons.map(b => b.x)) - Math.min(...rowBefore.buttons.map(b => b.x))),
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(Math.max(...r.buttons.map(b => b.x + b.w)) - Math.max(...rowBefore.buttons.map(b => b.x + b.w))),
            ).toBeLessThanOrEqual(1);
          }
        };

        const empty = await read(page);
        check('empty', empty);
        // The row under the box (model, thinking, speed, rings, the agenda number) is ONE line, and the number is in it.
        const status = await page.evaluate(() => {
          const row = document.querySelector('.fy-composer-actions');
          const elements = [
            ...(row?.querySelectorAll('button, .fy-context-ring, .fy-composer-quota, [data-agenda-line]') ?? []),
          ].filter(k => k.getBoundingClientRect().width > 0);
          const kids = elements.map(k => k.getBoundingClientRect());
          const own = row?.getBoundingClientRect();
          return {
            // What the row holds, left to right: printed, so a row that overflows says which readout did it.
            list: elements.map(k => {
              const r = k.getBoundingClientRect();
              return `${(k.getAttribute('class') ?? k.tagName).slice(0, 34)}|${(k.textContent ?? '').trim().slice(0, 14)}|x${Math.round(r.x)} w${Math.round(r.width)}`;
            }),
            height: own?.height ?? 0,
            right: own?.right ?? 0,
            tops: [...new Set(kids.map(r => Math.round(r.top + r.height / 2)))],
            maxRight: Math.max(...kids.map(r => r.right)),
            number: document.querySelector('[data-agenda-line]')?.textContent ?? null,
          };
        });
        process.stdout.write(`ROWKIDS ${cell.name}: ${status.list.join(' ; ')}\n`);
        await run.shot(page, `under-${cell.name}-0-row`);
        expect(status.tops.length, 'the row under the box is one line').toBeLessThanOrEqual(2);
        expect(status.height, "the row under the box is 32 px (the dock's fourth place)").toBeLessThanOrEqual(34);
        expect(status.maxRight, 'nothing is cut at the right').toBeLessThanOrEqual(status.right + 0.5);
        expect(status.number, 'the agenda number stands in the row').toMatch(/^\d{2}\+?$/);
        process.stdout.write(
          `STATUSROW ${cell.name}: height ${Math.round(status.height)} px, number ${status.number}\n`,
        );
        await field.click();
        await page.keyboard.type('Hi, one line', { delay: 3 });
        const one = await read(page);
        check('one line', one, empty);
        // No jump under the finger: the buttons do not move when typing begins.
        expect(
          Math.abs((one.buttons[0]?.y ?? 0) - (empty.buttons[0]?.y ?? 0)),
          'the buttons stay where they are for one line',
        ).toBeLessThanOrEqual(1);
        for (let i = 0; i < 'Hi, one line'.length; i += 1) await page.keyboard.press('Backspace');
        await page.keyboard.type(THREE_LINES, { delay: 0 });
        const three = await read(page);
        check('three lines', three, empty);
        expect(three.sameNode, 'the same text element, never remounted').toBe(true);
        expect(three.focused, 'focus stays').toBe(true);
        expect(three.row.h, 'the box grows by the lines of text').toBeGreaterThan(one.row.h);
        await run.shot(page, `under-${cell.name}-2-three-lines`);
        process.stdout.write(
          `BOXUNDER ${cell.name}: empty ${Math.round(empty.row.h)} px, one line ${Math.round(one.row.h)} px, three lines ${Math.round(three.row.h)} px, ${three.buttons.length} buttons\n`,
        );
      }));

  /** The call's group, as voice-mode-button.tsx draws it (the Start button is hidden, as the real one is replaced by the group). */
  const putCallOn = (page: Page): Promise<string[]> =>
    page.evaluate(() => {
      const start = document.querySelector<HTMLElement>('button[data-voice-mode-start]');
      const dock = start?.closest('.fy-composer-dock');
      if (start === null || start === undefined || dock === null || dock === undefined)
        throw new Error('no call button');
      start.style.display = 'none';
      // Dictation has no mic while the call is on (voice's own panel returns nothing then).
      for (const b of document.querySelectorAll<HTMLElement>('.fy-composer-dock button'))
        if (/dictat|speak|microphone|voice input/i.test(`${b.getAttribute('aria-label')} ${b.title}`) && b !== start)
          b.style.display = 'none';
      const group = document.createElement('div');
      group.className = 'fy-voice-talk-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Voice mode');
      group.innerHTML =
        '<div class="fy-voice-wave"><canvas></canvas></div>' +
        // THE SPEAKER LOCK's mark (Only my voice on), 16 px between the wave and the keys: the group holds it too.
        '<span class="fy-speaker-mark" data-speaker-mark="locked" tabindex="0"><svg width="16" height="16" aria-hidden="true"></svg></span>' +
        ['Mute mic', 'Mute reply voice', 'Stop voice mode']
          .map(
            l =>
              `<button class="fy-voice-talk" type="button" aria-label="${l}" style="min-width:44px;min-height:44px"></button>`,
          )
          .join('');
      // The real group stands where the Start button stood.
      start.parentElement?.insertBefore(group, start);
      const chain: string[] = [];
      for (let el: Element | null = group; el !== null && el !== dock.parentElement; el = el.parentElement)
        chain.push(`${el.tagName.toLowerCase()}.${el.className}`);
      return [
        chain.join(' < '),
        ...[...document.querySelectorAll('.fy-composer-dock button')].map(
          b => `${b.getAttribute('aria-label')}|${getComputedStyle(b).display}`,
        ),
      ];
    });

  for (const cell of CELLS)
    it(`${cell.name} with a call on: the group and Send have fixed places, nothing moves when a word is typed`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'dark' }, async (page, run) => {
        await run.goto(
          `/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark${cell.busy ? '&busy=zoe' : ''}`,
        );
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const labels = await putCallOn(page);
        // The rules in play are the REAL ones: voice's own sheet (voice-mode.css) is in the page next to chat.css, so a weight tie between them shows here.
        expect(
          await page.evaluate(() =>
            [...document.styleSheets].some(sheet => {
              try {
                return [...sheet.cssRules].some(rule => rule.cssText.includes('fy-voice-talk-group'));
              } catch {
                return false;
              }
            }),
          ),
          'the real voice sheet is in the page',
        ).toBe(true);
        expect(
          await page.evaluate(() => {
            const group = document.querySelector('.fy-voice-talk-group');
            return group === null ? null : getComputedStyle(group).order;
          }),
          "the group keeps its own place (voice's phone rule order: 2 does not win)",
        ).toBe('0');
        process.stdout.write(`CALLBUTTONS ${cell.name}: ${labels.join(', ')}\n`);
        await settled(page);
        const group = () =>
          page.evaluate(() => {
            const box = (el: Element | null) => {
              const r = el?.getBoundingClientRect();
              return r === undefined ? null : { x: r.x, y: r.y, w: r.width, h: r.height };
            };
            const row = document.querySelector('.fy-composer-row');
            const field = row?.querySelector('.fy-composer-input-layer :is(textarea, .fy-live-editor)') ?? null;
            const g = row?.querySelector('.fy-voice-talk-group') ?? null;
            const send = row?.querySelector('[data-composer-send]') ?? null;
            return {
              row: box(row ?? null),
              field: box(field),
              group: box(g),
              send: send !== null && getComputedStyle(send).display !== 'none' ? box(send) : null,
              parts: [...(g?.querySelectorAll('button') ?? [])].map(b => box(b)),
              start: [...(row?.querySelectorAll('.fy-composer-dock[data-composer-dock="start"] button') ?? [])]
                .map(b => box(b))
                .filter(b => b !== null && b.w > 0),
            };
          });
        const overlap = (
          a: { x: number; y: number; w: number; h: number },
          b: { x: number; y: number; w: number; h: number },
        ) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
        const check = (state: string, g: Awaited<ReturnType<typeof group>>) => {
          expect(g.group, `${state}: the call's group is drawn`).not.toBeNull();
          const items = [...g.start, ...g.parts, ...(g.send === null ? [] : [g.send])].filter(b => b !== null) as {
            x: number;
            y: number;
            w: number;
            h: number;
          }[];
          expect(new Set(items.map(b => Math.round(b.y))).size, `${state}: every button in one row`).toBe(1);
          for (let i = 0; i < items.length; i += 1)
            for (let j = i + 1; j < items.length; j += 1)
              expect(overlap(items[i]!, items[j]!), `${state}: no button over another`).toBe(false);
          expect(g.field!.y + g.field!.h, `${state}: under the text`).toBeLessThanOrEqual(
            (g.group as { y: number }).y + 2,
          );
          const right = Math.max(...items.map(b => b.x + b.w));
          expect(right, `${state}: inside the box`).toBeLessThanOrEqual(g.row!.x + g.row!.w + 0.5);
        };
        const empty = await group();
        check('call, empty', empty);
        await run.shot(page, `call-${cell.name}-1-empty`);
        await page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)').click();
        await page.keyboard.type('Hello', { delay: 3 });
        const words = await group();
        check('call, with words', words);
        expect(words.send, 'Send is drawn once there are words').not.toBeNull();
        // NOTHING MOVES when a word is typed: the group stays exactly where it was, and Send takes its own end cell.
        expect(Math.abs((words.group?.x ?? 0) - (empty.group?.x ?? 0)), 'the group does not jump').toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs((words.group?.y ?? 0) - (empty.group?.y ?? 0)), 'the group does not drop').toBeLessThanOrEqual(
          1,
        );
        expect(words.send!.x + words.send!.w, 'Send is at the end').toBeGreaterThanOrEqual(
          words.row!.x + words.row!.w - 12,
        );
        expect(words.send!.x, 'Send is right of the group').toBeGreaterThanOrEqual(
          words.group!.x + words.group!.w - 0.5,
        );
        await run.shot(page, `call-${cell.name}-2-words`);
        process.stdout.write(
          `CALLBOX ${cell.name}: empty ${Math.round(empty.row!.h)} px, with words ${Math.round(words.row!.h)} px; group x ${Math.round(empty.group!.x)} to ${Math.round(words.group!.x)}\n`,
        );
      }));

  for (const width of [390, 344])
    it(`${width}: one look each at a file attached and at dictation open: nothing over another, still one row of buttons`, () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        // A file attached (Send is then drawn: a file is a thing to send).
        const input = page.locator('.fy-composer input[type="file"]').first();
        if ((await input.count()) > 0) {
          await input.setInputFiles({
            name: 'notes.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('made-up notes'),
          });
          await settled(page);
          const r = await read(page);
          expect(new Set(r.buttons.map(b => Math.round(b.y))).size, 'file attached: one row of buttons').toBe(1);
          await run.shot(page, `look-${width}-file`);
        } else process.stdout.write(`LOOK ${width}: no file input found\n`);
        // Dictation open: press the dictation button, whatever the scene lets it do, and look.
        const mic = page
          .locator('.fy-composer-dock button')
          .filter({ hasNot: page.locator('[data-composer-send]') })
          .and(page.locator('[aria-label*="ictat" i], [aria-label*="peak" i], [title*="ictat" i]'))
          .first();
        if ((await mic.count()) > 0) {
          await mic.click({ timeout: 5_000 }).catch(() => undefined);
          await settled(page);
          const r = await read(page);
          await run.shot(page, `look-${width}-dictation`);
          process.stdout.write(
            `DICTATION ${width}: ${await mic.getAttribute('aria-label')}; buttons y ${r.buttons.map(b => Math.round(b.y)).join(',')} x ${r.buttons.map(b => Math.round(b.x)).join(',')}\n`,
          );
          // The recorder draws its own controls in its own bar above the box's row (a picture, not a rule): the box's own buttons stay put.
          const own = r.buttons.filter(b => b.y > r.field.y + r.field.h - 2);
          expect(own.length, 'dictation open: the box keeps its buttons under the text').toBeGreaterThanOrEqual(3);
        } else process.stdout.write(`LOOK ${width}: no dictation button found\n`);
      }));

  for (const width of [390, 344])
    it(`${width}: an opened item's own box (inside [data-ask-reply]) wears the same layout: the buttons stand under the text`, () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        // The item's box is the same composer inside the item's [data-ask-reply]: move the form there, as the item page holds it.
        await page.evaluate(() => {
          const form = document.querySelector('.fy-composer');
          if (form === null) throw new Error('no message box');
          const reply = document.createElement('div');
          reply.setAttribute('data-ask-reply', '');
          form.parentElement?.insertBefore(reply, form);
          reply.appendChild(form);
        });
        await settled(page);
        const item = await read(page);
        expect(
          item.buttons.every(b => b.y >= item.field.y + item.field.h - 2),
          "the item's box: buttons under the text",
        ).toBe(true);
        expect(item.field.w, "the item's box: the text has the whole width").toBeGreaterThan(item.row.w * 0.85);
        // ONE row of buttons also at 344 (the old 340 px rule would stand the two sides in columns, one button over another).
        expect(new Set(item.buttons.map(b => Math.round(b.y))).size, "the item's box: every button at one y").toBe(1);
        await run.shot(page, `item-${width}`);
        process.stdout.write(`ITEMBOX ${width}: row ${Math.round(item.row.h)} px\n`);
      }));

  it('the big screen keeps its one row: the buttons stand beside the text', () =>
    scene.open({ width: 1_440, height: 900, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      const r = await read(page);
      expect(r.buttons.every(b => b.y + b.h > r.field.y && b.y < r.field.y + r.field.h)).toBe(true);
    }));

  // THE ROW'S FINGER BANDS STAY WHERE THEIR KEY IS (pasquale, for the join with the rings): a band that slid up or left would put a press on the box's
  // lower edge, or on the chip beside it, into the readout. Under every ring (the rings and the single context ring, when the page draws them) a point
  // 6 px above the box's lower edge answers with the box, never with the ring; and the middle of every runtime chip answers with that chip.
  for (const width of [390, 344])
    it(`${width}: a press just above the row, over a ring, is the box's; the middle of a chip is the chip's`, () =>
      scene.open({ width, height: 800, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const read = await page.evaluate(() => {
          const boxBottom = document.querySelector('.fy-composer-row')?.getBoundingClientRect().bottom ?? 0;
          const rings = [
            ...document.querySelectorAll<HTMLElement>('.fy-composer-actions :is(.fy-ring, .fy-context-ring)'),
          ].filter(el => el.getBoundingClientRect().width > 0);
          const chips = [...document.querySelectorAll<HTMLElement>('.fy-composer-actions [data-runtime-chip]')].filter(
            el => el.getBoundingClientRect().width > 0,
          );
          const over = rings.map(ring => {
            const r = ring.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, boxBottom - 6);
            return {
              ring: ring.className,
              inRing: hit !== null && (ring.contains(hit) || hit.closest('.fy-composer-actions') !== null),
            };
          });
          const middles = chips.map(chip => {
            const r = chip.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return { chip: chip.getAttribute('data-runtime-chip'), own: hit !== null && chip.contains(hit) };
          });
          return { over, middles, rings: rings.length, chips: chips.length };
        });
        expect(read.chips, 'the runtime chips are in the row').toBeGreaterThan(0);
        expect(
          read.rings,
          'at least one ring is in the page (a row without one would stay green for nothing)',
        ).toBeGreaterThan(0);
        for (const m of read.middles) expect(m.own, `the middle of the ${m.chip} chip is the chip`).toBe(true);
        for (const o of read.over)
          expect(o.inRing, `6 px above the box's lower edge over ${o.ring} is the box's`).toBe(false);
        process.stdout.write(`FINGERBANDS ${width}: ${read.rings} ring(s), ${read.chips} chips\n`);
      }));

  // D16: THE SIZE OF THE BOX. A phone starts Large (the tests above); a device that chose Compact has ONE row until its text takes two lines.
  const SIZE_KEY = 'fy:conversation:composer-size';
  const tallOf = (page: Page): Promise<{ size: string | null; tall: boolean }> =>
    page.evaluate(() => {
      const form = document.querySelector('.fy-composer');
      return {
        size: form?.getAttribute('data-composer-size') ?? null,
        tall: form?.hasAttribute('data-composer-tall') === true,
      };
    });
  for (const width of [390, 344])
    it(`${width}, Compact: an empty box is never tall (also with the keys in a column); two lines make it Large until it is empty again`, () =>
      scene.open({ width, height: 800, scheme: 'dark' }, async (page, run) => {
        await page.addInitScript(key => localStorage.setItem(key, 'compact'), SIZE_KEY);
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        expect(await tallOf(page), 'empty, Compact').toEqual({ size: 'compact', tall: false });
        const empty = await read(page);
        // One row: the text is NOT over every button.
        expect(
          empty.buttons.some(b => b.y < empty.field.y + empty.field.h - 2),
          'Compact: a button stands beside the text',
        ).toBe(true);
        await run.shot(page, `size-compact-${width}-1-empty`);
        const field = page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
        await field.click();
        await page.keyboard.type('Hi, one line', { delay: 3 });
        expect((await tallOf(page)).tall, 'one line stays one row').toBe(false);
        await page.keyboard.type(THREE_LINES, { delay: 0 });
        await settled(page);
        expect((await tallOf(page)).tall, 'three lines take the Large shape').toBe(true);
        const three = await read(page);
        expect(
          three.buttons.every(b => b.y >= three.field.y + three.field.h - 2),
          'the keys stand under the text',
        ).toBe(true);
        await run.shot(page, `size-compact-${width}-2-three-lines`);
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Backspace');
        await settled(page);
        expect(await tallOf(page), 'empty again').toEqual({ size: 'compact', tall: false });
      }));

  it('the big screen chooses Large: the text over the whole width and every key in one row under it, also while empty', () =>
    scene.open({ width: 1_440, height: 900, scheme: 'dark' }, async (page, run) => {
      await page.addInitScript(key => localStorage.setItem(key, 'large'), SIZE_KEY);
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      const r = await read(page);
      expect(
        r.buttons.every(b => b.y >= r.field.y + r.field.h - 2),
        'the keys stand under the text',
      ).toBe(true);
      expect(r.field.w, 'the text has the whole width').toBeGreaterThan(r.row.w * 0.85);
      // The text AREA (the field's own box, around the editor's lines) is at least 38 px high.
      expect(
        await page.evaluate(
          () => document.querySelector('.fy-composer-input-layer')?.getBoundingClientRect().height ?? 0,
        ),
        'at least 38 px high',
      ).toBeGreaterThanOrEqual(38);
      await run.shot(page, 'size-large-1440');
    }));

  // THE OVERLAY OVER THE CHAT'S COLUMN ONLY (the owner, 26 Dec 2026, 5:32 PM: "the overlay should only overlay the chat segment, not the side panel
  // too"). Real browser over the real app, 1280 wide, the side panel open beside the chat: the agenda list (and an item of it, when the scene has one)
  // stands over the chat's column and nothing else; the side panel is in reach and in use while it is open; the column follows the panel; Escape typed in
  // the panel is the panel's own; a press on the chat's head closes; no aria-modal. The numbers are printed as `OVL ...`.
  it('an overlay stands over the chat column only: the side panel beside it stays in sight, in reach and in use', () =>
    scene.open({ width: 1_280, height: 800, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      await page.click('[aria-controls^="fy-ferret-side"]');
      await page.waitForSelector('.fy-ferret-side', { timeout: 30_000 });
      await settled(page);
      const look = () =>
        page.evaluate(() => {
          const box = (el: Element | null) => {
            const b = el?.getBoundingClientRect();
            return b === undefined ? null : { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom };
          };
          const side = document.querySelector('.fy-ferret-side');
          const sb = side?.getBoundingClientRect();
          const at = sb === undefined ? null : document.elementFromPoint(sb.x + sb.width / 2, sb.y + sb.height / 2);
          return {
            chat: box(document.querySelector('[data-chat-of]')),
            side: box(side),
            panel: box(document.querySelector('.fy-overlay__panel')),
            scrim: box(document.querySelector('.fy-overlay__scrim')),
            open: document.querySelector('[data-overlay-screen]') !== null,
            modal: document.querySelector('.fy-overlay__panel')?.getAttribute('aria-modal') ?? null,
            sideReachable: at !== null && side?.contains(at) === true,
            url: location.pathname + location.search,
          };
        });
      const stands = async (label: string) => {
        const o = await look();
        process.stdout.write(`OVL ${label}: ${JSON.stringify(o)}\n`);
        expect(o.open, `${label}: the overlay is open`).toBe(true);
        expect(
          o.chat !== null && o.panel !== null && o.scrim !== null && o.side !== null,
          `${label}: all the boxes are there`,
        ).toBe(true);
        const { chat, panel, scrim, side } = o as Required<{
          [K in 'chat' | 'panel' | 'scrim' | 'side']: NonNullable<(typeof o)[K]>;
        }>;
        expect(Math.abs(panel.x - chat.x), `${label}: the sheet starts where the chat does`).toBeLessThanOrEqual(1);
        expect(
          Math.abs(panel.r - chat.r),
          `${label}: the sheet ends where the chat does (its right edge = the chat column's)`,
        ).toBeLessThanOrEqual(1);
        expect(scrim.r, `${label}: the scrim stops at the chat column`).toBeLessThanOrEqual(side.x + 1);
        expect(o.sideReachable, `${label}: the middle of the side panel is the panel's own, not the sheet's`).toBe(
          true,
        );
        expect(o.modal, `${label}: not modal over a chat's column`).toBeNull();
        return o;
      };
      // (1) The agenda LIST, from the menu: over the chat's column only.
      await page.click('a[href="/d/ws/agenda"]');
      await page.waitForSelector('[data-overlay-screen]', { timeout: 30_000 });
      await settled(page);
      const list = await stands('list');
      await run.shot(page, 'overlay-list-1280');
      process.stdout.write('OVL step 2\n');
      // (2) The panel is USED: a press in it does not close the list, and the address stays.
      const side0 = list.side as NonNullable<typeof list.side>;
      await page.mouse.click(side0.x + side0.w / 2, side0.y + side0.h / 2);
      await settled(page);
      expect((await look()).open, 'a press in the side panel does not close the list').toBe(true);
      expect((await look()).url, 'the address did not change').toBe(list.url);
      process.stdout.write('OVL step 3\n');
      // (3) The column FOLLOWS THE PANEL: dragged wider, then closed, the sheet's right edge is the chat column's each time.
      await page.evaluate(() => document.documentElement.style.setProperty('--fy-w-ferret-side', '520px'));
      await settled(page);
      const wider = await stands('panel dragged wide');
      expect((wider.chat as NonNullable<typeof wider.chat>).w, 'the chat column is narrower for it').toBeLessThan(
        (list.chat as NonNullable<typeof list.chat>).w - 50,
      );
      await page.evaluate(() => document.documentElement.style.removeProperty('--fy-w-ferret-side'));
      await page.click('[aria-controls^="fy-ferret-side"]');
      await settled(page);
      const closed = await look();
      process.stdout.write(`OVL panel closed: ${JSON.stringify(closed)}\n`);
      expect(closed.side === null || closed.side.w === 0, 'the side panel is closed').toBe(true);
      expect(closed.open, 'the list stays open').toBe(true);
      expect(
        Math.abs((closed.panel?.r ?? 0) - (closed.chat?.r ?? 1)),
        'the sheet follows the closed panel',
      ).toBeLessThanOrEqual(1);
      // The toggle lies in the chat's head: with the panel closed that head is the chat column's, under the sheet's scrim. A real press at the button
      // (mouse, at its middle) opens the panel and leaves the sheet open, narrower at once; it does not close the sheet.
      const toggleBox = await page.evaluate(() => {
        const b = (document.querySelector('[aria-controls^="fy-ferret-side"]') as HTMLElement).getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      });
      await page.mouse.click(toggleBox.x, toggleBox.y);
      await settled(page);
      const reopened = await look();
      process.stdout.write(`OVL panel reopened by a press at the button: ${JSON.stringify(reopened)}\n`);
      expect(reopened.open, 'the press on the panel button leaves the sheet open').toBe(true);
      expect(reopened.side?.w ?? 0, 'the panel opens again beside the sheet').toBeGreaterThan(300);
      expect(
        Math.abs((reopened.panel?.r ?? 0) - (reopened.chat?.r ?? 1)),
        'the sheet is narrower at once, at the chat column',
      ).toBeLessThanOrEqual(1);
      process.stdout.write('OVL step 4\n');
      // (4) Escape typed IN the side panel is the panel's own; Escape in the sheet closes it.
      await page.evaluate(() => {
        const side = document.querySelector('.fy-ferret-side') as HTMLElement;
        const target = side.querySelector<HTMLElement>('button, [tabindex]') ?? side;
        target.focus();
      });
      await page.keyboard.press('Escape');
      await settled(page);
      expect((await look()).open, 'Escape typed in the side panel does not close the item').toBe(true);
      await page.evaluate(() => (document.querySelector('.fy-overlay__panel') as HTMLElement).focus());
      await page.keyboard.press('Escape');
      await settled(page);
      expect((await look()).open, 'Escape in the sheet closes it').toBe(false);
      process.stdout.write('OVL step 5\n');
      // (5) A press on the chat's head (inside the chat column, above the sheet) closes it through the scrim; the panel never does.
      await page.click('a[href="/d/ws/agenda"]');
      await page.waitForSelector('[data-overlay-screen]', { timeout: 30_000 });
      await settled(page);
      const again = await look();
      const chatTop = again.chat as NonNullable<typeof again.chat>;
      await page.mouse.click(chatTop.x + chatTop.w / 2, 6);
      await settled(page);
      expect((await look()).open, 'a press on the chat column above the sheet (its head) closes it').toBe(false);
    }));

  // EXPAND: the side column takes the chat's room, and the sheet (part of the chat's column) goes out of sight WITH the chat: still mounted, hidden,
  // nothing modal, Escape the panel's own; "back to size" shows both again as they were. (The fake machine holds no ask, so the sheet is the agenda
  // list: an ITEM's own and another ferret's are the same layer, but their rows need a real daemon and are not in this tier yet.)
  it('expand takes the sheet out of sight with the chat, back to size brings it back; the agenda number goes with the chat', () =>
    scene.open({ width: 1_280, height: 800, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      await page.click('[aria-controls^="fy-ferret-side"]');
      await page.waitForSelector('.fy-ferret-side', { timeout: 30_000 });
      await settled(page);
      await page.click('a[href="/d/ws/agenda"]');
      await page.waitForSelector('[data-overlay-screen]', { timeout: 30_000 });
      await settled(page);
      const read = () =>
        page.evaluate(() => {
          const r = (el: Element | null) => {
            const b = el?.getBoundingClientRect();
            return b === undefined ? null : { x: Math.round(b.x), w: Math.round(b.width), r: Math.round(b.right) };
          };
          const sheet = document.querySelector('[data-overlay-screen]');
          const number = document.querySelector('.fy-agenda-number');
          return {
            chat: r(document.querySelector('[data-chat-of]')),
            side: r(document.querySelector('.fy-ferret-side')),
            panel: r(document.querySelector('.fy-overlay__panel')),
            sheet: sheet === null ? 'unmounted' : getComputedStyle(sheet).visibility,
            inert: sheet?.hasAttribute('inert') ?? null,
            modal: document.querySelector('.fy-overlay__panel')?.getAttribute('aria-modal') ?? null,
            number:
              number === null
                ? null
                : {
                    ...r(number),
                    visible:
                      getComputedStyle(number).visibility !== 'hidden' && number.getBoundingClientRect().width > 0,
                  },
            expandLabel:
              document.querySelector('.fy-ferret-side [data-side-expand]')?.getAttribute('aria-label') ?? null,
          };
        });
      const before = await read();
      process.stdout.write(`OVL expand before: ${JSON.stringify(before)}\n`);
      const key = '.fy-ferret-side [data-side-expand]';
      expect(before.expandLabel, 'the expand key is offered in the side panel').not.toBeNull();
      await page.click(key);
      await settled(page);
      const expanded = await read();
      process.stdout.write(`OVL expanded: ${JSON.stringify(expanded)}\n`);
      expect(expanded.sheet, 'the sheet is out of sight with the chat').toBe('hidden');
      expect(expanded.inert, 'and inert').toBe(true);
      expect(expanded.modal, 'nothing modal').toBeNull();
      expect(expanded.chat?.w ?? 0, 'the chat has no width').toBe(0);
      // Escape while expanded is the panel's own (it goes back to size, as it always did); it never CLOSES the hidden sheet.
      await page.keyboard.press('Escape');
      await settled(page);
      const afterEscape = await read();
      expect(afterEscape.sheet, 'Escape while expanded never closes the sheet').not.toBe('unmounted');
      if (afterEscape.sheet === 'hidden') {
        await page.click(key);
        await settled(page);
      }
      const back = await read();
      process.stdout.write(`OVL back to size: ${JSON.stringify(back)}\n`);
      expect(back.sheet, 'back to size shows the sheet').toBe('visible');
      expect(
        Math.abs((back.panel?.r ?? 0) - (back.chat?.r ?? 1)),
        'in the chat column again, as before',
      ).toBeLessThanOrEqual(1);
      expect(back.panel?.x, 'where it stood').toBe(before.panel?.x);
    }));

  // PHONE: the sheet covers the page and is modal, as before (no side panel on a phone, so no chat column to stand over).
  it('390: the sheet covers the page and is modal, as before', () =>
    scene.open({ width: 390, height: 780, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      await page.evaluate(() => (document.querySelector('.fy-agenda-number') as HTMLElement).click());
      await page.waitForSelector('[data-overlay-screen]', { timeout: 30_000 });
      await settled(page);
      const o = await page.evaluate(() => {
        const r = (el: Element | null) => {
          const b = el?.getBoundingClientRect();
          return b === undefined
            ? null
            : { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
        };
        return {
          panel: r(document.querySelector('.fy-overlay__panel')),
          modal: document.querySelector('.fy-overlay__panel')?.getAttribute('aria-modal') ?? null,
          vw: window.innerWidth,
        };
      });
      process.stdout.write(`OVL phone: ${JSON.stringify(o)}\n`);
      expect(o.modal, 'modal on a phone').toBe('true');
      expect(o.panel?.w ?? 0, 'the sheet takes the whole width').toBeGreaterThanOrEqual(o.vw - 1);
      await run.shot(page, 'overlay-list-390');
    }));
});
