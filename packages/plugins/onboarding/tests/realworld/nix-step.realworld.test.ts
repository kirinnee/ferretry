/** THE NIX STEP in a real browser (`fixtures/nix-step-scene.tsx`): the Nix page says what Nix is, where it goes, what it asks and what follows; nothing scrolls. FY_NIXSTEP_SHOTS_DIR keeps the pictures. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({
  entry: 'fixtures/nix-step-scene.tsx',
  from: `${import.meta.dir}/../integration/app`,
  shots: 'NIXSTEP',
});
const CELLS = [
  { width: 1280, height: 720, mode: 'light' as const },
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 844, mode: 'dark' as const },
];
const CASES = ['express', 'express-free', 'custom', 'custom-there', 'custom-fits'];
const NIX_PAGE = new Set(['express', 'express-free', 'custom']);

for (const cell of CELLS)
  describe(`the Nix step ${cell.width}x${cell.height} ${cell.mode}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-step-page]');
          await settled(page);
          await new Promise(resolve => setTimeout(resolve, 500));
          const m = await page.evaluate(() => {
            const box = (q: string): number[] | null => {
              const e = document.querySelector(q);
              if (e === null) return null;
              const b = e.getBoundingClientRect();
              return [Math.round(b.top), Math.round(b.bottom), Math.round(b.left), Math.round(b.right)];
            };
            const q = (s: string): string => document.querySelector(s)?.textContent ?? '';
            return {
              vh: innerHeight,
              sh: document.documentElement.scrollHeight,
              sw: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              page: (document.querySelector('[data-step-page]') as HTMLElement | null)?.innerText ?? '',
              facts: q('[data-express-nix-facts], [data-tools-nix-facts]'),
              after: q('[data-express-nix-then]'),
              skip: q('[data-express-nix-skip], [data-tools-nix-skip]'),
              there: q('[data-tools-nix-there]'),
              footer: box('[data-step-footer]'),
              under: (() => {
                const f = document.querySelector('[data-step-footer]')?.getBoundingClientRect();
                const last = Math.max(
                  0,
                  ...[...document.querySelectorAll('[data-step-footer] button')].map(
                    b => b.getBoundingClientRect().bottom,
                  ),
                );
                return f === undefined ? -1 : Math.round(f.bottom - last);
              })(),
              clipped: [...document.querySelectorAll('[data-express-nix-facts] dd, [data-tools-nix-facts] dd')]
                .filter(e => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth)
                .map(e => e.textContent),
              buttons: [...document.querySelectorAll('button')].map(b => (b.textContent ?? '').trim()),
            };
          });
          console.log('MEASURE', cell.width, cell.mode, kase, JSON.stringify(m));
          await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: true });
          expect(m.sw, `${kase}: no sideways scroll`).toBeLessThanOrEqual(0);
          expect(m.clipped, `${kase}: no fact is cut off or runs past the window`).toEqual([]);
          expect(m.sh, `${kase}: the page is not taller than the window (${m.sh} > ${m.vh})`).toBeLessThanOrEqual(m.vh);
          expect(m.footer?.[1] ?? 0, `${kase}: the buttons are in view`).toBeLessThanOrEqual(m.vh);
          if (NIX_PAGE.has(kase)) {
            expect(m.page).toContain('Ferretry needs Nix');
            expect(m.facts).toContain('/nix, for the whole computer');
            expect(m.facts).toContain('/home/anna/.local/share/ferretry/nix/0954f7ee2f6b/profile');
            // Express says what follows; the Custom list under the facts already says it
            expect(m.after).toBe(kase === 'custom' ? '' : 'Then it installs tmux, git and Chrome.');
            expect(m.skip).toBe('If you skip this, tmux stays missing and no ferret can start.');
            expect(m.facts).toContain('Programs folder');
            expect(m.buttons).toContain('Install Nix');
            // the footer ends 16px under its last button (the headless window has no safe edge of its own)
            expect(m.under, `${kase}: the footer ends 16px under the last button`).toBeLessThanOrEqual(17);
          }
          if (kase === 'custom-there') {
            expect(m.there).toContain('Nix 2.30.0 is already on this computer, in /nix.');
            expect(m.page).not.toContain('Ferretry needs Nix');
          }
          if (kase === 'custom-fits') expect(m.page).toContain('Nix does not fit here');
        }),
      );
  });
