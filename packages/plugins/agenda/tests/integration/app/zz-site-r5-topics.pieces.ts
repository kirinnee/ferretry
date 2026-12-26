/** Round 4, segment 8: the Topic tab of Kai's chat on a phone: the chip row and the five topics under it, 12 px of air above the chips and under the last topic. */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-topics-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

export const PIECES: readonly Piece[] = [
  {
    name: 's8-feat-topics-r5-390',
    query: '',
    selector: '[data-phone-tab-row]',
    /** A press on the chip, as a person opens the tab; the panel is drawn in the slot. */
    prep: async page => {
      await page.click('[data-phone-chip="topics.topic"]');
      await page.waitForSelector('[data-ferret-topics]', { timeout: 10_000 });
    },
    shot: '[data-site="topics"]',
    widths: [390],
    height: 900,
    clip: async (page: Pg, box: Box) => {
      const r = await page.evaluate(() => {
        const n = (value: number): number => Math.round(value * 10) / 10;
        const row = document.querySelector('[data-phone-tab-row]')?.getBoundingClientRect() ?? null;
        const chips = [...document.querySelectorAll('[data-phone-chip]')].map(chip => {
          const b = chip.getBoundingClientRect();
          return `${chip.getAttribute('data-phone-chip')}:"${chip.textContent ?? ''}"${chip.getAttribute('aria-selected') === 'true' ? '*' : ''}@${String(n(b.left))}-${String(n(b.right))}`;
        });
        const cards = [...document.querySelectorAll('[data-topic-row]')].map(card => {
          const b = card.getBoundingClientRect();
          return `"${(card.textContent ?? '').replace(/\s+/gu, ' ').trim()}" h${String(n(b.height))}`;
        });
        const last = document.querySelector('[data-topic-row]:last-of-type')?.getBoundingClientRect() ?? null;
        const list = document.querySelector('[data-ferret-topics]')?.getBoundingClientRect() ?? null;
        const plus = document.querySelector('[data-instance-grid-open]');
        return {
          rowTop: row?.top ?? null,
          rowBottom: row?.bottom ?? null,
          chips: chips.join(' | '),
          plus: plus === null ? 'none' : `"${plus.textContent ?? ''}" ${String(n(plus.getBoundingClientRect().width))}x${String(n(plus.getBoundingClientRect().height))}`,
          label: (document.querySelector('[data-ferret-topics] h2')?.textContent ?? '').trim(),
          cards: cards.join(' || '),
          lastBottom: (list?.bottom ?? 0) > (last?.bottom ?? 0) ? list?.bottom ?? null : last?.bottom ?? null,
          listLeft: list?.left ?? null,
          listRight: list?.right ?? null,
          chatShown: [...document.querySelectorAll('[data-site-chat]')].map(el => getComputedStyle(el.parentElement ?? el).display).join(','),
          alerts: [...document.querySelectorAll('[role="alert"]')].map(el => (el.textContent ?? '').trim()).join(' / '),
          status: [...document.querySelectorAll('[data-ferret-topics] [role="status"]')].map(el => (el.textContent ?? '').trim()).join(' / '),
          vw: document.documentElement.clientWidth,
          boxW: box.width,
        };
      });
      if (r.rowTop === null || r.lastBottom === null) throw new Error('no chip row or topic list');
      const top = r.rowTop - 12;
      const bottom = r.lastBottom + 12;
      note(
        `TOPICSR5 row ${String(r.rowTop)}-${String(r.rowBottom)} chips ${r.chips} plus ${r.plus} | label "${r.label}" | cards ${r.cards} | list x ${String(r.listLeft)}..${String(r.listRight)} last bottom ${String(r.lastBottom)} chat display ${r.chatShown} | alerts "${r.alerts}" status "${r.status}" | vw ${String(r.vw)} | clip top ${String(top)} bottom ${String(bottom)} ${String(r.vw)}x${String(bottom - top)}`,
      );
      return { x: 0, y: top, width: r.vw, height: bottom - top };
    },
  },
];
