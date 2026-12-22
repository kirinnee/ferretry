/**
 * A FERRET'S EMPTY REPLY FIELD SHOWS ITS WHOLE PLACEHOLDER (end-list E208b), in a real browser over the REAL app on the fake
 * machine (`fixtures/mobile-scene.tsx`).
 *
 * At 390 the Answer-quickly deck's composer was 326px wide against 382px in the chat (the foot's 16px inset on top of the
 * page's 16px gutter), so the field was 148px idle and 102px busy (the Interrupt button joins the row) and the placeholder
 * read "Message this fe…" or "Message t…". 5.0 has no deck (the ask page's conversation panel is paused, see the Agenda
 * README), so the same guard now stands on the one place a ferret's reply field is drawn: Conversation's composer on the
 * ferret's chat. Idle and busy, light and dark, on a phone and a desktop, it must be wide enough for the whole
 * placeholder line (idle "Message this ferret"; a running turn, whose send queues, "Add to the queue": the busy row keeps its
 * five 44px targets in one row and leaves a 390px field 139px, so the shorter line is what fits).
 *
 * Needs fonts in the browser (a font-less Chromium draws zero-width text; the test says so). Set
 * `FY_DECK_REPLY_SHOTS_DIR` to keep `<width>-<theme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneServerCommand, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_DECK_REPLY_SHOTS_DIR ?? '';
/** The reply field of a ferret's chat: Conversation's composer. */
const COMPOSER = '[data-session-input] .fy-live-editor';
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;

let browser: Browser;
let server: ReturnType<typeof Bun.spawn> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  server = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 90_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 120_000);

afterAll(() => {
  server?.kill();
});

/** The chat opens on kai: his turn is idle, or running (`?busy=kai`). */
const STATES = [
  { name: 'idle', busy: '' },
  { name: 'busy', busy: 'kai' },
] as const;

const VIEWPORTS = [
  // 344 is the Galaxy Fold's folded cover screen: its row stacks each side (chat.css) so the field still shows its placeholder.
  { width: 344, height: 760, phone: true },
  { width: 390, height: 844, phone: true },
  { width: 1_440, height: 900, phone: false },
] as const;

/** Every width x scheme row (the narrowest phone first); `cells` runs one phone-light and one desktop-dark of them (all six under FY_VISUAL_GRID=full). */
const GRID = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(theme => ({ viewport, theme, width: viewport.width, scheme: theme })),
  ),
);

describe('the chat reply field shows its whole placeholder', () => {
  for (const { viewport, theme } of GRID)
    for (const state of STATES)
      it(`${state.name} ferret, ${viewport.width}, ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          colorScheme: theme,
        });
        try {
          const tab = await context.newPage();
          tab.setDefaultTimeout(20_000);
          const busy = state.busy === '' ? '' : `&busy=${state.busy}`;
          await tab.goto(`${origin}/d/ws/ferrets/kai/chat?theme=studio-${theme}${busy}`);
          await tab.waitForSelector(COMPOSER, { timeout: 30_000 });
          await settled(tab);
          expect(await tab.$$('[data-composer-interrupt]')).toHaveLength(state.busy === '' ? 0 : 1);
          const reading = await tab.evaluate(selector => {
            const editor = document.querySelector(selector) as HTMLElement;
            const placeholder = editor.getAttribute('data-placeholder') ?? '';
            // The placeholder drawn whole: its text measured in the field's own type, on one line.
            const canvas = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
            canvas.font = getComputedStyle(editor).font;
            return {
              field: editor.getBoundingClientRect().width,
              whole: canvas.measureText(placeholder).width,
              placeholder,
            };
          }, COMPOSER);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.width}-${theme}-${state.name}.png`) });
          // A running turn queues the send, and its shorter line is what the 390 phone's one row has room for.
          expect(reading.placeholder).toBe(state.busy === '' ? 'Message this ferret' : 'Add to the queue');
          expect(reading.whole, 'the browser has fonts, so the text has a width').toBeGreaterThan(0);
          expect(reading.field, 'the field is wide enough for the whole placeholder').toBeGreaterThanOrEqual(
            reading.whole,
          );
        } finally {
          await context.close();
        }
      });
});
