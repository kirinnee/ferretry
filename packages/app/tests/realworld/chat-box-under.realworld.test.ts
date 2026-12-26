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
});
