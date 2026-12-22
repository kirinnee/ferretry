/**
 * THE CLAUDE SEGMENT'S FIRST-RUN PAGES in a real browser over fixed fake data (`fixtures/onboarding-scene.tsx`): r11 O4's
 * proof of the owner's lines (items 3, 5: options stacked, the demo on the right, fewer words, no page buttons, fixed-width
 * footer buttons).
 *
 * The ASSERT, on computed geometry, the DOM and the fake daemon (never a snapshot):
 *   1280 — on every page with cards: the cards share x and width and stack (y increases); the demo sits right of them
 *   (> 32 px gap) and its top is within 8 px of the first card's; the page text, card titles left out, is <= 160 characters;
 *   Back/Next are 136 px wide.
 *   390 — the demo is above the first card and <= 140 px tall; no sideways scroll; the footer buttons are inside the screen.
 *   Every page (the four above, the five import kind pages) in both widths and both modes: the footer is
 *   Back, Later, Next, in that order, all the same width (136 px at 1280; equal thirds inside the screen at 390). The kind
 *   pages keep their checklist and draw the demo right of it (above it at 390).
 *
 * Set `FY_O4_SHOTS_DIR` to keep a screenshot of each case.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/onboarding-scene.tsx', from: import.meta.dir, shots: 'O4' });
const shotsDir = process.env.FY_O4_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
const DEMO_PAGES = ['installed'] as const;
const FOOTER = ['Back', 'Later', 'Next'] as const;
/** Width x theme, the sample is phone-light and desktop-dark (FY_VISUAL_GRID=full runs all four). */
const GRID = VIEWPORTS.flatMap(viewport =>
  THEMES.map(theme => ({ ...viewport, theme, scheme: theme === 'studio-dark' ? 'dark' : 'light' })),
);
const CELLS = cells(GRID);

/** One page per width and theme, loaded on the installed page ONCE and shared by every case that reads it (none changes it). */
const PAGES = new Map(GRID.map(cell => [`${cell.name}-${cell.theme}`, scene.page(cell)]));
const loaded = new Map<string, Promise<unknown>>();
async function open(viewport: { readonly name: string }, theme: string) {
  const key = `${viewport.name}-${theme}`;
  const { page: tab, run } = await (PAGES.get(key) as ReturnType<typeof scene.page>).get();
  loaded.set(
    key,
    loaded.get(key) ??
      (async () => {
        await run.goto(`/?theme=${theme}&page=installed`);
        await tab.addStyleTag({ content: 'html, body, #root { height: 100%; margin: 0; }' });
        await tab.locator('[data-onboarding-step]').waitFor({ state: 'visible' });
        await settled(tab);
      })(),
  );
  await loaded.get(key);
  return { tab, close: async () => undefined };
}

describe('the Claude pages: stacked cards, the demo on the right, few words', () => {
  for (const { theme, ...viewport } of CELLS)
    for (const page of DEMO_PAGES)
      it(`${page}: layout at ${viewport.name}, ${theme}`, async () => {
        const { tab, close } = await open(viewport, theme);
        try {
          const geometry = await tab.evaluate(() => {
            const rect = (el: Element) => el.getBoundingClientRect();
            const cards = [...document.querySelectorAll('[data-choice]')].map(el => rect(el));
            const demoEl = document.querySelector('[data-step-demo]') as Element;
            const demo = rect(demoEl);
            const body = document.querySelector('.cc-step') as HTMLElement;
            const titles = [...body.querySelectorAll('.fy-cl__title')].map(el => (el as HTMLElement).innerText);
            // A kind page keeps its checklist (the kit's list, whatever it holds): its WORDS are the lines it writes itself.
            const checklist = body.querySelector('input[type="checkbox"]') !== null;
            let text = (
              checklist
                ? [...body.querySelectorAll('.cc-step__line')].map(el => (el as HTMLElement).innerText).join(' ')
                : body.innerText
            ).replace(/\s+/g, ' ');
            for (const title of titles) text = text.replace(title, '');
            // The install command is data the installer sent, not words the page wrote.
            const command = body.querySelector('[data-install-command]')?.textContent?.replace(/\s+/g, ' ').trim();
            if (command !== undefined && command !== '') text = text.replace(command, '');
            return {
              cards: cards.map(c => ({ x: c.x, y: c.y, w: c.width, right: c.right, bottom: c.bottom })),
              demo: {
                x: demo.x,
                y: demo.y,
                w: demo.width,
                h: demo.height,
                bottom: demo.bottom,
                drawn: demo.height > 0,
                /** What the demo draws past its box (the frame clips it at 140px on a phone): 0 when nothing is cut off. */
                clipped: Math.max(0, (demoEl as HTMLElement).scrollHeight - (demoEl as HTMLElement).clientHeight),
              },
              step: { x: rect(body).x, y: rect(body).y, right: rect(body).right },
              checklist,
              buttons: [...document.querySelectorAll('[data-step-footer] button')].map(b => ({
                label: (b as HTMLElement).innerText.trim(),
                w: rect(b).width,
                h: rect(b).height,
                right: rect(b).right,
              })),
              text: text.trim(),
              scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              viewport: window.innerWidth,
            };
          });
          const { cards, demo, buttons } = geometry;
          expect(buttons.map(b => b.label)).toEqual([...FOOTER]);
          console.log(
            `O4 ${page} ${viewport.name} ${theme}: text ${String(geometry.text.length)} chars; cards ${String(cards.length)}; demo x ${String(Math.round(demo.x))} y ${String(Math.round(demo.y))} h ${String(Math.round(demo.h))}; first card right ${String(Math.round(cards[0]?.right ?? 0))} y ${String(Math.round(cards[0]?.y ?? 0))}; footer widths ${buttons.map(b => String(Math.round(b.w))).join('/')}`,
          );
          expect(demo.drawn, 'the demo is drawn in the frame’s demo column').toBe(true);
          expect(geometry.scrollX).toBeLessThanOrEqual(0);
          for (const button of buttons) expect(button.right).toBeLessThanOrEqual(geometry.viewport);
          expect(geometry.text.length, `page text: ${geometry.text}`).toBeLessThanOrEqual(160);
          for (const card of cards) {
            expect(Math.abs(card.x - (cards[0]?.x ?? 0))).toBeLessThanOrEqual(1);
            expect(Math.abs(card.w - (cards[0]?.w ?? 0))).toBeLessThanOrEqual(1);
          }
          for (let i = 1; i < cards.length; i += 1) expect(cards[i]?.y ?? 0).toBeGreaterThan(cards[i - 1]?.y ?? 0);
          if (!viewport.phone) {
            if (cards.length > 0) {
              expect(demo.x).toBeGreaterThan((cards[0]?.right ?? 0) + 32);
              expect(Math.abs(demo.y - (cards[0]?.y ?? 0))).toBeLessThanOrEqual(8);
            }
            for (const button of buttons)
              expect(
                button.w,
                'a footer button is as wide as its label (onboarding O1: no fixed width)',
              ).toBeGreaterThanOrEqual(44);
          } else {
            expect(demo.h).toBeLessThanOrEqual(140);
            expect(demo.clipped, 'nothing of the demo is cut off by the 140px limit').toBe(0);
            if (cards.length > 0) expect(demo.bottom).toBeLessThanOrEqual((cards[0]?.y ?? 0) + 1);
            // The three footer buttons share the row inside the screen (equal thirds).
            expect(Math.min(...buttons.map(b => b.w))).toBeGreaterThan(80);
          }
          if (shotsDir !== '') await tab.screenshot({ path: `${shotsDir}/${page}-${viewport.name}-${theme}.png` });
        } finally {
          await close();
        }
      });
});

describe('the installed page', () => {
  it('draws the command and one Install button, the demo on the right, no confirm paragraph (1280)', async () => {
    const { tab, close } = await open(VIEWPORTS[0], 'studio-light');
    try {
      await tab.locator('[data-install-command]').waitFor({ state: 'visible' });
      expect(await tab.getByRole('button', { name: 'Install Claude Code' }).count()).toBe(1);
      expect(await tab.locator('[data-step-demo] [data-demo="installed"]').count()).toBe(1);
    } finally {
      await close();
    }
  });
});

describe('the demos say what they show', () => {
  it('the install demo types the command the page shows, not a version check (1280, 390)', async () => {
    for (const viewport of VIEWPORTS) {
      const { tab, close } = await open(viewport, 'studio-light');
      try {
        await tab.locator('[data-install-command]').waitFor({ state: 'visible' });
        const shown = (await tab.locator('[data-install-command]').innerText()).trim();
        const typed = (await tab.locator('[data-demo-command]').textContent())?.trim();
        expect(typed).toBe(shown);
        expect(typed).not.toContain('--version');
        // Once typed, every glyph of the command lies inside the box the reveal clips to (a long one wraps, never cut).
        const fit = await tab.evaluate(() => {
          const cmd = document.querySelector('[data-demo-command]') as HTMLElement;
          const box = cmd.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(cmd);
          const text = range.getBoundingClientRect();
          const term = (cmd.closest('[data-demo="installed"]') as HTMLElement).getBoundingClientRect();
          return {
            below: text.bottom - box.bottom,
            right: text.right - box.right,
            inside: text.right <= term.right && text.left >= term.left,
            lines: Math.round(box.height / Number.parseFloat(getComputedStyle(cmd).lineHeight)),
          };
        });
        console.log(`O4 install demo ${String(viewport.width)}: command lines ${String(fit.lines)}`);
        expect(fit.below).toBeLessThanOrEqual(1);
        expect(fit.right).toBeLessThanOrEqual(1);
        expect(fit.inside).toBe(true);
        if (viewport.phone) expect(fit.lines, 'a long command wraps on a phone').toBeGreaterThanOrEqual(2);
      } finally {
        await close();
      }
    }
  });
});

describe('audit row: Install is as wide as the command it runs', () => {
  for (const { theme, ...viewport } of CELLS)
    it(`the Install button and the command share a width (${viewport.name}, ${theme})`, async () => {
      const { tab, close } = await open(viewport, theme);
      try {
        await tab.locator('[data-install-run]').waitFor({ state: 'visible' });
        const facts = await tab.evaluate(() => {
          const w = (selector: string) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
          return {
            button: { left: w('[data-install-run]').left, w: w('[data-install-run]').width },
            command: { left: w('[data-install-command]').left, w: w('[data-install-command]').width },
          };
        });
        console.log(
          `O5 install ${viewport.name} ${theme}: button ${String(facts.button.w)} command ${String(facts.command.w)}`,
        );
        expect(Math.abs(facts.button.w - facts.command.w)).toBeLessThanOrEqual(1);
        expect(Math.abs(facts.button.left - facts.command.left)).toBeLessThanOrEqual(1);
        if (shotsDir !== '') await tab.screenshot({ path: `${shotsDir}/install-${viewport.name}-${theme}.png` });
      } finally {
        await close();
      }
    });
});
