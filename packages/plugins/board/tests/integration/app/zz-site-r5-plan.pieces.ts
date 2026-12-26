/** Round 3b, segment 8: the plan card taller: the task page from its top to 12 px under its Spec section (version 1 waits for the owner's yes). */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-plan-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/** From the top of the page to 12 px under the last whole block of section `last`. */
const throughSection =
  (last: string) =>
  async (page: Pg, box: Box) => {
    const m = await page.evaluate((section: string) => {
      const rect = (selector: string): DOMRect | null =>
        document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const n = (value: number | null | undefined): number => Math.round((value ?? -1) * 10) / 10;
      const sections = [...document.querySelectorAll('[data-section]')].map(
        el => `${el.getAttribute('data-section') ?? ''} ${String(n(el.getBoundingClientRect().top))}-${String(n(el.getBoundingClientRect().bottom))}`,
      );
      return {
        end: rect(`[data-section="${section}"]`)?.bottom ?? null,
        sections: sections.join(' | '),
        pageBottom: rect('[data-site="plan"]')?.bottom ?? null,
        vw: document.documentElement.clientWidth,
        spec: (document.querySelector('[data-section="spec"]')?.textContent ?? '').slice(0, 500),
        depends: (document.querySelector('[data-section="depends"]')?.textContent ?? '').slice(0, 200),
        history: (document.querySelector('[data-section="history"]')?.textContent ?? '').slice(0, 300),
      };
    }, last);
    const end = (m.end ?? box.y + box.height) + 12;
    note(
      `PLANR4 ${last} | sections ${m.sections} | page bottom ${String(Math.round(m.pageBottom ?? -1))} clip end ${String(Math.round(end))} vw ${String(m.vw)} | spec "${m.spec}" | depends "${m.depends}" | history "${m.history}"`,
    );
    return { x: 0, y: box.y, width: m.vw, height: end - box.y };
  };

export const PIECES: readonly Piece[] = [
  {
    // Header, the ask, the three steps, then the Spec section: version 1 waits for the owner's yes. Scene CSS hides the one line the page
    // adds beside Approve only where the Loops plugin is offered ("Rounds stop after 6 rounds, ..."): the page as a machine with Loops off draws it.
    name: 's8-feat-plan-first-r5-390',
    query: '',
    selector: '[data-site="plan"]',
    widths: [390],
    css: '.fy-work-approve__note{display:none !important}',
    clip: throughSection('spec'),
  },
];
