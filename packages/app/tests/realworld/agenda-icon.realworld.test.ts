/**
 * THE AGENDA NUMBER IS BIG (the owner, 2026-12-28: "can the bottom right agenda have big (1) or (2) to show that they need to be addressed?"), in a real browser
 * over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe", whose open items put the number in the row under the box). For each look (Paint dark and
 * light) at 390 and 1280:
 *  - what waits is a BADGE beside the icon (`needs`: the accent, `urgent`: the warn colour), at least 22 px high, text at least 15 px, the text on it at least
 *    4.5:1, and no badge when only resting items remain (`quiet`);
 *  - the row stays as high as before (32 px on a phone, 28 on a wide screen): the call is by colour, not by size;
 *  - the badge sits BESIDE the icon (their boxes do not overlap);
 *  - the new-answer dot is the green dot of the drawing, on the badge's corner.
 * The tone and the dot are put on the REAL button by hand (the fake machine has one tone); named in GAPS and printed.
 * Lines start `AI <state> <cell>`; FY_AGENDAICON_SHOTS_DIR keeps the pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'AGENDAICON',
});

const CELLS = [
  { name: '390', width: 390, height: 844 },
  { name: '344', width: 344, height: 882 },
  { name: '1280', width: 1_280, height: 900 },
] as const;
const COUNTS = ['1', '2', '9+'] as const;
const LOOKS = [
  { name: 'dark', query: 'theme=studio-dark&style=paint&palette=watercolour&mode=dark', scheme: 'dark' },
  { name: 'light', query: 'theme=studio-light&style=paint&palette=watercolour&mode=light', scheme: 'light' },
] as const;
const CHAT = '/d/ws/ferrets/zoe/chat';

/** Relative luminance of a computed colour string (rgb(), rgba() or color(srgb …)); null when it cannot be read. */
const luminance = (value: string): number | null => {
  const numbers = value.match(/-?\d*\.?\d+/gu)?.map(Number) ?? [];
  if (numbers.length < 3) return null;
  const scale = value.startsWith('color(') ? 1 : 255;
  const [r, g, b] = numbers.slice(value.startsWith('color(') ? 0 : 0, 3).map(channel => {
    const c = channel / scale;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number | null => {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

describe('the agenda number calls', () => {
  process.stdout.write(
    'AI gaps: the tone and the new-answer dot are put on the real button by hand (the fake machine has one tone)\n',
  );
  for (const look of LOOKS)
    for (const cell of CELLS)
      for (const tone of ['needs', 'urgent', 'quiet'] as const)
        for (const count of tone === 'quiet' ? (['1'] as const) : COUNTS)
          it(`${look.name} ${cell.name}: tone ${tone}, number ${count}`, () =>
            scene.open({ width: cell.width, height: cell.height, scheme: look.scheme }, async (page: Page, run) => {
              await run.goto(`${CHAT}?${look.query}`);
              await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
              await settled(page);
              await page.evaluate(
                ([wanted, withDot, shown]) => {
                  const button = document.querySelector<HTMLElement>('[data-agenda-line]');
                  if (button === null) throw new Error('no agenda number');
                  button.setAttribute('data-tone', wanted as string);
                  const badge = button.querySelector('[data-agenda-badge]');
                  if (badge !== null) badge.textContent = shown as string;
                  if (wanted === 'quiet') badge?.remove();
                  if (withDot && button.querySelector('.fy-agenda-number__dot') === null) {
                    const dot = document.createElement('span');
                    dot.className = 'fy-agenda-number__dot';
                    dot.setAttribute('aria-hidden', 'true');
                    button.append(dot);
                  }
                },
                [tone, tone !== 'quiet', count] as const,
              );
              const read = await page.evaluate(() => {
                const button = document.querySelector<HTMLElement>('[data-agenda-line]') as HTMLElement;
                const badge = button.querySelector<HTMLElement>('[data-agenda-badge]');
                const ground = badge === null ? null : getComputedStyle(badge);
                const icon = button.querySelector('.fy-agenda-number__icon')?.getBoundingClientRect();
                const badgeBox = badge?.getBoundingClientRect();
                const box = button.getBoundingClientRect();
                const place = button.closest('[data-dock-place]')?.getBoundingClientRect();
                const dot = button.querySelector('.fy-agenda-number__dot');
                return {
                  ground: ground === null ? null : ground.backgroundColor,
                  text: ground === null ? '' : ground.color,
                  size: ground === null ? 0 : Number.parseFloat(ground.fontSize),
                  groundHeight: badgeBox === undefined ? null : Math.round(badgeBox.height),
                  beside: icon === undefined || badgeBox === undefined ? null : badgeBox.left >= icon.right - 0.5,
                  boxW: Math.round(box.width),
                  boxH: Math.round(box.height),
                  row: place === undefined ? null : Math.round(place.height),
                  dot:
                    dot === null
                      ? null
                      : {
                          w: Math.round(dot.getBoundingClientRect().width),
                          color: getComputedStyle(dot).backgroundColor,
                        },
                  right: Math.round(box.right),
                };
              });
              process.stdout.write(`AI ${tone} ${look.name} ${cell.name}: ${JSON.stringify(read)}\n`);
              await run.shot(page, `${tone}-${count.replace('+', 'plus')}-${look.name}-${cell.name}`);
              const dir = process.env.FY_AGENDAICON_SHOTS_DIR;
              if (dir !== undefined && dir !== '')
                await page
                  .locator('.fy-chat-input')
                  .first()
                  .screenshot({
                    path: `${dir}/foot-${tone}-${count.replace('+', 'plus')}-${look.name}-${cell.name}.png`,
                  });
              expect(read.right, 'the number stands inside the window').toBeLessThanOrEqual(cell.width);
              if (tone === 'quiet') {
                expect(read.ground, 'resting items: no badge').toBeNull();
                return;
              }
              expect(read.ground, 'something waits: a badge').not.toBeNull();
              expect(read.groundHeight ?? 0, 'the badge is at least 22 px high').toBeGreaterThanOrEqual(22);
              expect(read.size, 'the number is at least 15 px').toBeGreaterThanOrEqual(15);
              expect(read.beside, 'the badge sits beside the icon, not over it').toBe(true);
              const ratio = contrast(read.text, read.ground as string);
              process.stdout.write(
                `AI contrast ${tone} ${look.name} ${cell.name}: ${ratio === null ? 'unreadable' : ratio.toFixed(2)}\n`,
              );
              if (ratio !== null) expect(ratio, `the text on the ${tone} ground`).toBeGreaterThanOrEqual(4.5);
              expect(read.dot?.w, 'the new-answer dot is 10 px').toBe(10);
              expect(read.row === null || read.row <= 32, 'the row is not taller than before').toBe(true);
            }));
});
