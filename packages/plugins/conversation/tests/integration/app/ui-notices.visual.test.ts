/**
 * THE FERRET PAGE'S QUIET CHROME, in a real browser at 390 and 1280, light and dark (owner bugs of the 5.0 preview, 2026-12-20):
 *
 *  1. the unprovable-transcript notice is ONE line (its details and the read failure behind a tap), Check again on that line;
 *  2. the composer's focus is ONE thin ring, from the design system's focus token: no thick inner band, no second ring;
 *  3. no stray dot rides the composer's top edge;
 *  4. the conversation runs right down to the composer: no empty band between its last line and the box, and "Jump to latest"
 *     FLOATS over the conversation (it takes no layout space and shows only when the reader has scrolled up).
 *
 * The scene (`fixtures/ui-notices-scene.tsx`) is the real Transcript, Composer and notice. Set `FY_UI_NOTICES_SHOTS_DIR` to keep
 * `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);

setDefaultTimeout(30_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_UI_NOTICES_SHOTS_DIR ?? '';
const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-ui-notices-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/ui-notices-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the ui-notices scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', viewport: { width: 1_280, height: 800 }, phone: false },
  { name: '390', viewport: { width: 390, height: 844 }, phone: true },
] as const;

const open = async (
  viewport: (typeof VIEWPORTS)[number],
  scheme: 'light' | 'dark',
  query: string,
): Promise<{ tab: Page; close: () => Promise<void> }> => {
  const context = await browser.newContext({
    viewport: viewport.viewport,
    colorScheme: scheme,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(`${origin}/?theme=studio-${scheme}${viewport.phone ? '&compact=1' : ''}${query}`);
  if (query.includes('&panel=1')) return { tab, close: async () => await context.close() };
  await tab.waitForSelector(FIELD);
  await tab.waitForSelector('.fy-transcript-content > :last-child');
  // Nothing is still moving, and the transcript's own height has held still.
  await tab.evaluate(
    () =>
      new Promise<void>(done => {
        const scroller = document.querySelector('.fy-transcript');
        const measure = (): string => `${String(scroller?.scrollHeight)}x${String(scroller?.clientHeight)}`;
        let last = measure();
        let still = 0;
        const frame = (): void => {
          const now = measure();
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 20) done();
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
  );
  return { tab, close: async () => await context.close() };
};

const scrollTo = async (tab: Page, where: 'end' | 'up'): Promise<void> => {
  if (where === 'end') {
    await tab.evaluate(() => {
      const scroller = document.querySelector('.fy-transcript') as HTMLElement;
      scroller.scrollTop = scroller.scrollHeight;
    });
  } else {
    // A reader's own wheel: the follow model reads a wheel as the reader leaving the tail, which a script's scrollTop is not.
    const scroller = await tab.locator('.fy-transcript').boundingBox();
    if (scroller === null) throw new Error('no transcript');
    await tab.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2);
    await tab.mouse.wheel(0, -700);
  }
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
};

/** How many different colours a region of the page has: 1 is flat. Decoded in the page from a screenshot of it. */
const distinctColours = async (
  tab: Page,
  clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Promise<number> => {
  const png = (await tab.screenshot({ clip })).toString('base64');
  return await tab.evaluate(async (data: string) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const seen = new Set<number>();
    for (let at = 0; at < pixels.length; at += 4)
      seen.add(((pixels[at] as number) << 16) | ((pixels[at + 1] as number) << 8) | (pixels[at + 2] as number));
    return seen.size;
  }, png);
};

const shot = async (tab: Page, name: string, state: string, scheme: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}-${scheme}-${state}.png`) });
};

for (const viewport of sampledEntries(VIEWPORTS))
  for (const scheme of schemesAt(VIEWPORTS, viewport))
    describe(`the ferret page's quiet chrome (${viewport.name}, ${scheme})`, () => {
      it('draws the transcript notice as ONE line with Check again on it, the details behind a tap', async () => {
        const { tab, close } = await open(viewport, scheme, '&notice=1');
        try {
          const notice = await tab.evaluate(() => {
            const section = document.querySelector('[data-transcript-unbound]') as HTMLElement;
            const check = [...section.querySelectorAll('button')].find(button => button.textContent === 'Check again');
            const sentence = section.querySelector('[data-transcript-unbound-summary]') as HTMLElement;
            return {
              height: section.getBoundingClientRect().height,
              checkInside: check !== undefined && section.contains(check),
              checkTop: check?.getBoundingClientRect().top ?? -1,
              sentenceTop: sentence.getBoundingClientRect().top,
              checkVisible: check !== undefined && check.getBoundingClientRect().height > 0,
              checkHeight: check?.getBoundingClientRect().height ?? 0,
              issueVisible: (section.querySelector('[data-session-issue]') as HTMLElement).checkVisibility() ? 1 : 0,
              separateIssue: document.querySelectorAll('[data-session-issue]:not([data-transcript-unbound] *)').length,
            };
          });
          await shot(tab, viewport.name, 'notice', scheme);
          expect(notice.checkVisible).toBe(true);
          expect(notice.checkInside).toBe(true);
          // One line: the sentence and the button share a row, and the whole notice is no taller than a control plus its padding.
          expect(Math.abs(notice.checkTop - notice.sentenceTop)).toBeLessThan(20);
          expect(notice.height).toBeLessThanOrEqual(notice.checkHeight + 16);
          expect(notice.issueVisible).toBe(0);
          expect(notice.separateIssue).toBe(0);
          await tab.click('[data-transcript-unbound-summary]');
          await shot(tab, viewport.name, 'notice-open', scheme);
        } finally {
          await close();
        }
      });

      for (const style of ['studio', 'briefing'])
        it(`focuses the composer with ONE thin ring (${style}): no thick band inside it, no second ring outside it`, async () => {
          const { tab, close } = await open(viewport, scheme, `&style=${style}`);
          await tab.evaluate(sel => (document.querySelector(sel) as HTMLElement).focus(), FIELD);
          try {
            await tab.waitForFunction(() => document.activeElement?.closest('.fy-composer-input-layer') != null);
            const ring = await tab.evaluate(() => {
              const row = document.querySelector('.fy-composer-row') as HTMLElement;
              const rowStyle = getComputedStyle(row);
              const field = getComputedStyle(document.activeElement as HTMLElement);
              const token = Number.parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--focus-width'),
              );
              return {
                token,
                border: Number.parseFloat(rowStyle.borderTopWidth),
                outline: rowStyle.outlineStyle === 'none' ? 0 : Number.parseFloat(rowStyle.outlineWidth),
                // Every shadow's spread: a halo (outside) or a band (inset) is a spread above 0; the resting 1px highlight has none.
                spreads: (rowStyle.boxShadow === 'none' ? [] : rowStyle.boxShadow.split(/,(?![^(]*\))/u)).map(part =>
                  Number.parseFloat(
                    (part.replace(/rgba?\([^)]*\)|color\([^)]*\)/gu, '').match(/-?\d+(?:\.\d+)?px/gu) ?? [])[3] ?? '0',
                  ),
                ),
                fieldShadow: field.boxShadow,
                fieldOutline: field.outlineStyle,
              };
            });
            // The ring is the design system's focus token, drawn once: its width, inside the box. No halo outside, no inset band.
            expect(ring.outline).toBe(ring.token);
            expect(ring.border).toBeLessThanOrEqual(2);
            expect(Math.max(0, ...ring.spreads)).toBe(0);
            expect(ring.fieldShadow).toBe('none');
            expect(ring.fieldOutline).toBe('none');
            await shot(tab, viewport.name, `composer-focus-${style}`, scheme);
          } finally {
            await close();
          }
        });

      for (const style of ['geist', 'antiposh'])
        for (const texture of ['off', 'on'] as const)
          it(`draws no pattern behind the conversation or the composer; the texture is only a faint page-edge layer when asked for (${style}, texture ${texture})`, async () => {
            const { tab, close } = await open(
              viewport,
              scheme,
              `&style=${style}${texture === 'on' ? '&texture=on' : ''}`,
            );
            try {
              const read = await tab.evaluate(() => {
                const layer = getComputedStyle(document.documentElement, '::before');
                const bodyImage = getComputedStyle(document.body).backgroundImage;
                const surface = getComputedStyle(document.querySelector('.kt-chat-surface') as HTMLElement);
                const alpha = (colour: string): number => {
                  const parts = colour.match(/[\d.]+/gu) ?? [];
                  return parts.length < 4 ? (colour === 'transparent' ? 0 : 1) : Number.parseFloat(parts[3] ?? '1');
                };
                return {
                  layerShown: layer.display !== 'none',
                  layerImage: layer.backgroundImage,
                  layerOpacity: Number.parseFloat(layer.opacity),
                  layerZ: layer.zIndex,
                  bodyFirstLayer: bodyImage.split(/,(?![^(]*\))/u)[0]?.trim(),
                  surfaceAlpha: alpha(surface.backgroundColor),
                };
              });
              // The body never draws the pattern, in any style, with the texture off or on.
              expect(read.bodyFirstLayer).toBe('none');
              if (texture === 'off') {
                expect(read.layerShown).toBe(false);
              } else {
                expect(read.layerShown).toBe(true);
                expect(read.layerImage).not.toBe('none');
                // Faint, under every box that paints a background, and the chat paints the page colour over it: flat to read.
                expect(read.layerOpacity).toBeLessThanOrEqual(0.5);
                expect(read.layerZ).toBe('-1');
                expect(read.surfaceAlpha).toBe(1);
              }
              if (!viewport.phone) {
                // The bare page edge beside the pane: flat with the texture off, a visible faint pattern with it on. (Antiposh's own film grain
                // is a separate overlay: it makes the count of colours non-1 in both, so only Geist is held to "exactly flat".)
                const colours = await distinctColours(tab, { x: 0, y: 100, width: 56, height: 400 });
                if (style === 'geist') {
                  if (texture === 'off') expect(colours).toBe(1);
                  else expect(colours).toBeGreaterThan(1);
                }
              }
              await shot(tab, viewport.name, `texture-${style}-${texture}`, scheme);
            } finally {
              await close();
            }
          });

      // A reading surface that is not the chat: Glass's panel is translucent, so with the texture on its dots showed through (review of
      // 5747cf4f57: the Insights results table). Proof by subtraction: with the texture ON, the panel's empty body is pixel-identical
      // whether the pattern layer is drawn or hidden, while the bare page beside it is not.
      it('a translucent Glass panel with a results table does not show the texture through', async () => {
        const { tab, close } = await open(viewport, scheme, '&style=glass&panel=1&texture=on');
        try {
          await tab.waitForSelector('[data-reading-panel] table');
          const clips = await tab.evaluate(() => {
            const panel = (
              document.querySelector('[data-reading-panel] .kt-panel') as HTMLElement
            ).getBoundingClientRect();
            const table = (document.querySelector('[data-reading-panel] table') as HTMLElement).getBoundingClientRect();
            return {
              // The empty part of the panel, below the table: inside the panel's edge, with no text on it.
              body: {
                x: panel.x + 8,
                y: table.bottom + 24,
                width: panel.width - 16,
                height: panel.bottom - table.bottom - 40,
              },
              // The bare page above the panel.
              page: { x: 0, y: 4, width: 24, height: 40 },
            };
          });
          const drawn = {
            body: await tab.screenshot({ clip: clips.body }),
            page: await tab.screenshot({ clip: clips.page }),
          };
          await tab.addStyleTag({ content: 'html::before { display: none !important; }' });
          const hidden = {
            body: await tab.screenshot({ clip: clips.body }),
            page: await tab.screenshot({ clip: clips.page }),
          };
          expect(drawn.page.equals(hidden.page), 'the pattern is really on the bare page').toBe(false);
          expect(drawn.body.equals(hidden.body), 'the panel shows none of it').toBe(true);
          await tab.reload();
          await tab.waitForSelector('[data-reading-panel] table');
          await shot(tab, viewport.name, 'texture-glass-panel-on', scheme);
        } finally {
          await close();
        }
      });

      it('has no stray dot on the composer’s top edge', async () => {
        const { tab, close } = await open(viewport, scheme, '');
        try {
          const dots = await tab.evaluate(() => {
            const composer = document.querySelector('.fy-composer') as HTMLElement;
            const edge = composer.getBoundingClientRect().top;
            return [...document.querySelectorAll<HTMLElement>('body *')]
              .filter(element => {
                const box = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return (
                  box.width > 0 &&
                  box.width <= 12 &&
                  Math.abs(box.height - box.width) <= 1 &&
                  Number.parseFloat(style.borderTopLeftRadius) >= box.width / 2 &&
                  style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                  Math.abs(box.top - edge) < 16 &&
                  element.closest('button, input, textarea, svg') === null
                );
              })
              .map(element => element.className);
          });
          expect(dots).toEqual([]);
        } finally {
          await close();
        }
      });

      for (const style of ['studio', 'briefing'])
        it(`runs the conversation right down to the composer, and floats Jump to latest over it (${style})`, async () => {
          const { tab, close } = await open(viewport, scheme, `&style=${style}`);
          try {
            await scrollTo(tab, 'end');
            const atEnd = await tab.evaluate(() => {
              const scroller = document.querySelector('.fy-transcript') as HTMLElement;
              const last = document.querySelector('.fy-transcript-content > :last-child') as HTMLElement;
              const input = document.querySelector('.fy-chat-input') as HTMLElement;
              return {
                gap: input.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
                scrollerBottom: scroller.getBoundingClientRect().bottom,
                inputTop: input.getBoundingClientRect().top,
                pills: document.querySelectorAll('.fy-jump-latest').length,
                shells: document.querySelectorAll('.fy-jump-latest-shell').length,
              };
            });
            // The scroller ends where the composer's column begins: nothing sits between them.
            expect(Math.abs(atEnd.scrollerBottom - atEnd.inputTop)).toBeLessThanOrEqual(1);
            // What is left is the transcript's own bottom padding (one flow step) and the box's small top padding, never a band.
            expect(atEnd.gap).toBeLessThanOrEqual(32);
            expect(atEnd.pills).toBe(0);
            await shot(tab, viewport.name, `end-${style}`, scheme);

            const before = await tab.evaluate(
              () => (document.querySelector('.fy-transcript') as HTMLElement).getBoundingClientRect().height,
            );
            await scrollTo(tab, 'up');
            await tab.waitForSelector('.fy-jump-latest');
            // The pill fades in over 140ms: measure and shoot it settled, not mid-fade.
            await tab.waitForFunction(() =>
              document
                .getAnimations()
                .filter(entry => entry.effect?.getComputedTiming().endTime !== Infinity)
                .every(entry => entry.playState === 'finished'),
            );
            const up = await tab.evaluate(() => {
              const pill = document.querySelector('.fy-jump-latest') as HTMLElement;
              const scroller = document.querySelector('.fy-transcript') as HTMLElement;
              const input = document.querySelector('.fy-chat-input') as HTMLElement;
              const box = pill.getBoundingClientRect();
              return {
                position: getComputedStyle(pill.closest('.fy-jump-latest-shell') ?? pill).position,
                scroller: scroller.getBoundingClientRect().height,
                pillBottom: box.bottom,
                inputTop: input.getBoundingClientRect().top,
                pillTop: box.top,
                scrollerTop: scroller.getBoundingClientRect().top,
              };
            });
            expect(up.position).toBe('absolute');
            // It takes NO layout space: the scroller is as tall as it was with no pill.
            expect(up.scroller).toBe(before);
            // It floats just above the composer, over the conversation.
            expect(up.pillBottom).toBeLessThanOrEqual(up.inputTop + 1);
            expect(up.inputTop - up.pillBottom).toBeLessThanOrEqual(24);
            expect(up.pillTop).toBeGreaterThan(up.scrollerTop);
            await shot(tab, viewport.name, `up-${style}`, scheme);
          } finally {
            await close();
          }
        });
    });
