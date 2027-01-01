/**
 * A LINE AT THE TOP MOVES NOTHING, in a real browser over the REAL app: a connection line put into the strip that hangs over the page, and an
 * empty line put into the strip that stands in the flow, leave the page's top, its first box and the message box exactly where they were.
 * (The dead-computer bar and the offline line were in the flow: each took its height from the page, and an empty line took 13 px.)
 *
 * And THE LINE OVER THE MESSAGE BOX ("Answered ...: Back to it"): it moves neither the talk nor the box. It stands IN the row "Nothing more from ...",
 * whose words it covers; over a row with something to press in it, and over that row when it says what was refused. Its marks are those of
 * Agenda's `AnsweredInChat` and `FerretEnd`; only a browser says whether it takes the rule.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

describe('the lines at the top', () => {
  it('a connection line and an empty line move nothing', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?asks=1&theme=studio-light');
      await page.waitForSelector('[data-slot="status-float"]', { state: 'attached' });
      await settled(page, { within: 30_000 });
      const read = () =>
        page.evaluate(() => {
          const top = (selector: string) =>
            Math.round(document.querySelector(selector)?.getBoundingClientRect().top ?? -1);
          return { main: top('[data-slot="main"]'), composer: top('[data-composer-send]') };
        });
      const before = await read();
      await page.evaluate(() => {
        const line = document.createElement('div');
        line.className = 'fy-dead__bar';
        line.setAttribute('data-test-line', '');
        line.textContent = 'Laptop has not answered since 3:42 PM.';
        document.querySelector('[data-slot="status-float"]')?.append(line);
        const empty = document.createElement('p');
        empty.className = 'fy-shell-line';
        // Two more empty things, as the views of a real computer leave there: nothing stands between them either.
        document
          .querySelector('[data-slot="status"]')
          ?.append(empty, document.createElement('div'), document.createElement('div'));
      });
      await run.shot(page, 'status-float-390-line');
      const after = await read();
      const drawn = await page.evaluate(() => {
        const box = document.querySelector('[data-test-line]')?.getBoundingClientRect();
        return {
          height: Math.round(box?.height ?? 0),
          position: getComputedStyle(document.querySelector('[data-slot="status-float"]') as Element).position,
        };
      });
      expect(drawn.height, 'the line is really drawn').toBeGreaterThan(20);
      expect(drawn.position).toBe('absolute');
      expect(after, 'the page and the message box stand where they stood').toEqual(before);

      const overTheBox = (row: string, role: string) =>
        page.evaluate(
          ([rowInside, lineRole]) => {
            const place = document.querySelector('[data-dock-place="chat-answers"]') as HTMLElement;
            for (const old of place.querySelectorAll('[data-test-row]')) old.remove();
            const end = document.createElement('div');
            end.className = 'fy-ferret-end';
            end.setAttribute('data-ferret-end', 'nothing');
            end.setAttribute('data-test-row', '');
            end.innerHTML = rowInside as string;
            place.append(end);
            const box = (node: Element | null) => {
              const { top, bottom } = (node as Element).getBoundingClientRect();
              return { top: Math.round(top), bottom: Math.round(bottom) };
            };
            const composer = () => box(document.querySelector('[data-composer-send]')).top;
            const without = { row: box(end), composer: composer() };
            const sent = document.createElement('div');
            sent.className = 'fy-chat-answers__sent';
            sent.setAttribute('data-test-row', '');
            sent.innerHTML = `<p class="fy-ask-page__line" data-agenda-answered="" role="${lineRole}"><span>${'The machine did not take that, try it again in a while. '.repeat(lineRole === 'alert' ? 3 : 1)}</span></p>`;
            end.before(sent);
            const moved = { row: box(end), composer: composer() };
            return { without, moved, line: box(sent.firstElementChild), words: getComputedStyle(end).opacity };
          },
          [row, role] as const,
        );
      const plain = await overTheBox('<span>Nothing more from Zoe.</span>', 'status');
      await run.shot(page, 'answered-line-390');
      expect(plain.moved, 'neither the row nor the message box moves').toEqual(plain.without);
      expect(plain.line.top, 'the line stands in the row').toBe(plain.moved.row.top);
      expect(plain.line.bottom, 'and ends in it, off the message box').toBeLessThanOrEqual(plain.moved.row.bottom);
      expect(plain.words, 'the words under it are not seen').toBe('0');
      const putOff = await overTheBox('<p class="fy-put-off"><span>Nothing more. 2 are put off.</span></p>', 'status');
      expect([putOff.line.top, putOff.words]).toEqual([putOff.moved.row.top, '0']);
      const pressed = await overTheBox('<span>Nothing more.</span><button class="kt-btn">Show</button>', 'status');
      expect(pressed.moved).toEqual(pressed.without);
      expect(pressed.line.bottom, 'a row with a button is not covered').toBeLessThanOrEqual(pressed.moved.row.top);
      expect(pressed.words).toBe('1');
      const refused = await overTheBox('<span>Nothing more from Zoe.</span>', 'alert');
      expect(refused.moved).toEqual(refused.without);
      expect(refused.line.bottom - refused.line.top, 'a refusal of more than one row').toBeGreaterThan(40);
      expect(refused.line.bottom, 'and it never lies on the row or the message box').toBeLessThanOrEqual(
        refused.moved.row.top,
      );
      expect(refused.words).toBe('1');
    });
  });
});
