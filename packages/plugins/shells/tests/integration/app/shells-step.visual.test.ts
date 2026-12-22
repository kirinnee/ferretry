/**
 * THE SHELLS ONBOARDING STEP in a real browser over fake data (r10 O13): the real step body inside the shell's frame (the
 * frame is wrapped in the fixture only), at 1280 and 390 wide, light and dark, for the two things it can say: nix is
 * missing (what ferrets use instead), and the check failed ("Couldn't check", with a retry).
 *
 * Set `FY_SHELLS_STEP_SHOTS_DIR` to keep `<viewport>-<scheme>-<missing|unreadable>.png`.
 */
import { describe, expect, it } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/shells-step-scene.tsx', from: import.meta.dir, shots: 'SHELLS_STEP' });

const VARIANTS = [
  { name: '1280', width: 1_280, height: 720, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
/** Width x scheme, the sample is phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four. Both outcomes always run. */
const GRID = VARIANTS.flatMap(variant => (['light', 'dark'] as const).map(scheme => ({ ...variant, scheme })));
const CELLS = cells(GRID);

describe('The Shells onboarding step', () => {
  for (const { scheme, ...variant } of CELLS) {
    const live = scene.page({ ...variant, scheme });
    for (const outcome of ['missing', 'unreadable'] as const)
      it(`reads clearly inside the shell's frame (${variant.name}, ${scheme}, ${outcome})`, async () => {
        const { page, run } = await live.get();
        {
          await run.goto(`/?theme=studio-${scheme}&case=${outcome}`);
          await page.waitForSelector(`[data-testid="shells-step"][data-outcome="${outcome}"]`);
          await settled(page);
          const text = (await page.textContent('[data-testid="shells-step"]')) ?? '';
          if (outcome === 'unreadable') {
            expect(text).toContain('Couldn’t check');
            expect(await page.$$('[data-shells-step-retry]')).toHaveLength(1);
          } else {
            expect(text).toContain('Nix is missing');
            expect(await page.$$('[data-shells-step-retry]')).toHaveLength(0);
          }
          expect(await page.$$('[data-step-later]'), 'the body draws no Later of its own').toHaveLength(0);
          expect(await page.$$('h1'), 'one title: the frame’s').toHaveLength(1);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          await run.shot(page, `${variant.name}-${scheme}-${outcome}`);
        }
      }, 60_000);
  }
});

/**
 * r11 O13: THE SHELLS PAGE, laid out as the owner asked (items 3 and 5): the picture on the right, the words cut. Real
 * Chromium over fake data inside the real step frame. At 1280 the demo (`[data-step-demo]`) is right of the words (gap
 * > 32px) and top-aligned with them (within 8px); at 390 it is above them and at most 140px tall, with nothing
 * scrolling sideways. The page text is at most 160 characters, it has no button of its own when nix is missing (the one
 * retry button of the failed check is the only exception), and Next saves nothing: the page registers no commit.
 */
describe('r11 O13: the Shells page layout', () => {
  for (const { scheme, ...variant } of CELLS) {
    const live = scene.page({ ...variant, scheme });
    for (const outcome of ['missing', 'unreadable'] as const)
      it(`puts the demo beside the words and keeps them short (${variant.name}, ${scheme}, ${outcome})`, async () => {
        const { page, run } = await live.get();
        {
          await run.goto(`/?theme=studio-${scheme}&case=${outcome}`);
          await page.waitForSelector(`[data-testid="shells-step"][data-outcome="${outcome}"]`);
          // The 560 ms entrance is finished, not slept through.
          await settled(page);
          const look = await page.evaluate(() => {
            const luminance = (css: string): number => {
              const [r = 0, g = 0, b = 0] = (css.match(/[\d.]+/g) ?? []).map(Number);
              return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            };
            const root = document.documentElement;
            const copy = document.querySelector('.fy-shells-step p') as HTMLElement;
            return {
              palette: root.dataset.palette,
              mode: root.dataset.mode,
              bg: luminance(getComputedStyle(document.body).backgroundColor),
              fg: luminance(getComputedStyle(copy).color),
            };
          });
          expect(look.palette).toBe('studio');
          expect(look.mode).toBe(scheme);
          // The mode colours are computed from the palette selectors, not just attributes: dark is dark ink-on-night.
          if (scheme === 'dark') {
            expect(look.bg, 'dark: the page background is dark').toBeLessThan(0.25);
            expect(look.fg, 'dark: the words are light').toBeGreaterThan(0.6);
          } else {
            expect(look.bg, 'light: the page background is light').toBeGreaterThan(0.75);
            expect(look.fg, 'light: the words are dark').toBeLessThan(0.4);
          }
          const m = await page.evaluate(() => {
            const box = (node: Element | null) => {
              const r = node?.getBoundingClientRect() ?? new DOMRect();
              return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
            };
            const step = document.querySelector('[data-testid="shells-step"]');
            const body = document.querySelector('.fy-spf__body') as HTMLElement;
            const words = [...(step?.children ?? [])].filter(node => !node.hasAttribute('data-step-demo'));
            const demo = document.querySelector('[data-step-demo]') as HTMLElement | null;
            const footer = ['[data-step-back]', '[data-step-later]', '[data-step-next]'].map(s =>
              box(document.querySelector(s)),
            );
            return {
              demo: box(demo),
              hasDemo: demo !== null && demo.textContent !== '',
              words: words.map(box),
              // The whole main area: the copy column AND the demo column the portal draws beside it.
              text: (document.querySelector('.fy-spf__main') as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
              buttons: body.querySelectorAll('button').length,
              writes: window.__writes,
              overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
              viewport: window.innerWidth,
              footer,
              clipped: [...body.querySelectorAll('p')].filter(p => p.scrollWidth > p.clientWidth + 1).length,
            };
          });
          expect(m.hasDemo, 'the picture is drawn into the frame’s demo column, and only for a real answer').toBe(
            outcome === 'missing',
          );
          expect(m.words.length).toBeGreaterThan(0);
          if (outcome === 'unreadable') {
            // No picture claims what ferrets use when the check failed: nothing to place beside the words.
          } else if (variant.phone) {
            expect(m.demo.bottom).toBeLessThanOrEqual((m.words[0]?.y ?? 0) + 1);
            expect(m.demo.h).toBeLessThanOrEqual(140);
            for (const button of m.footer) {
              expect(button.x).toBeGreaterThanOrEqual(0);
              expect(button.right).toBeLessThanOrEqual(m.viewport);
            }
          } else {
            const wordsRight = Math.max(...m.words.map(word => word.right));
            expect(m.demo.x).toBeGreaterThan(wordsRight + 32);
            expect(Math.abs(m.demo.y - (m.words[0]?.y ?? 0))).toBeLessThanOrEqual(8);
          }
          expect(m.overflowX).toBe(false);
          expect(m.text.length, `main area text (${m.text.length}): ${m.text}`).toBeLessThanOrEqual(160);
          expect(m.buttons).toBe(outcome === 'unreadable' ? 1 : 0);
          expect(m.writes, 'nothing here is a pick, so nothing is registered to save').toEqual([]);
          expect(m.clipped).toBe(0);
          await run.shot(page, `after-${variant.name}-${scheme}-${outcome}`);
        }
      }, 60_000);
  }
});

/**
 * r11 O13 (review item 2): the demo's motion is REAL. By the time the page is measured the 560 ms animation is over, so
 * presence at 1300 ms would pass with the animation deleted. Here a fresh copy of each demo row is inserted (the same
 * stylesheet rule matches it, and CSS starts its animation at once), paused, and read at its start and its end: the start
 * is invisible and lifted, the end is at rest. With motion reduced there is no animation and the rows are at rest.
 */
describe('r11 O13: the Shells demo animates', () => {
  const DESKTOP = { width: 1_280, height: 720, scheme: 'light' } as const;
  const motion = scene.page(DESKTOP, { context: { reducedMotion: 'no-preference' } });
  const still = scene.page(DESKTOP, { context: { reducedMotion: 'reduce' } });
  async function open(reduced: boolean) {
    const { page, run } = await (reduced ? still : motion).get();
    await run.goto('/?theme=studio-light&case=missing');
    await page.waitForSelector('[data-shells-demo]');
    return { page };
  }
  const probe = () => {
    const demo = document.querySelector('[data-shells-demo]') as HTMLElement;
    return ['.fy-shd__row[data-without]', '.fy-shd__row--with'].map(selector => {
      const row = (demo.querySelector(selector) as HTMLElement).cloneNode(true) as HTMLElement;
      row.dataset.probe = '';
      demo.append(row);
      const running = row.getAnimations().filter(a => (a as CSSAnimation).animationName === 'fy-shd-in');
      const read = (at: number | undefined) => {
        for (const a of running) {
          a.pause();
          if (at !== undefined) a.currentTime = at;
        }
        const style = getComputedStyle(row);
        const lift = new DOMMatrix(style.transform === 'none' ? undefined : style.transform).m42;
        return { opacity: Number(style.opacity), lift };
      };
      const start = read(0);
      const end = read(10_000);
      row.remove();
      return { animations: running.length, start, end };
    });
  };
  it('plays: each row starts invisible and lifted, and ends visible and at rest', async () => {
    const { page } = await open(false);
    {
      const rows = await page.evaluate(probe);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.animations, 'a CSS animation runs on the row').toBe(1);
        expect(row.start.opacity, 'it starts invisible').toBeLessThan(0.05);
        expect(row.start.lift, 'it starts lifted').toBeLessThan(-4);
        expect(row.end.opacity, 'it ends visible').toBe(1);
        expect(row.end.lift, 'it ends at rest').toBe(0);
      }
    }
  }, 60_000);
  it('with motion reduced nothing animates and the finished picture is already there', async () => {
    const { page } = await open(true);
    {
      const rows = await page.evaluate(probe);
      for (const row of rows) {
        expect(row.animations).toBe(0);
        expect(row.start.opacity).toBe(1);
        expect(row.start.lift).toBe(0);
      }
    }
  }, 60_000);
});
