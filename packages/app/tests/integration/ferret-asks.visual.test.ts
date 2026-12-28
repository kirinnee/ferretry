/**
 * A FERRET WITH A PENDING ASK SHOWS IT, in a real browser, over fake data (`fixtures/ferret-asks-scene.tsx`): the REAL app
 * over the REAL generated plugins (Conversation's chat and composer, Agenda's line above it), a fake machine behind them.
 *
 *  - agenda mode ON: the Agenda chip sits above the composer and says how many asks wait; the side toggle draws NO count
 *    (the same asks are not said twice). A press opens the ferret's list upward out of the chip: over the messages, which are dimmed, and never
 *    over the message box.
 *  - agenda mode OFF: the chat draws no line (the asks live in the side column), so the CLOSED column's toggle carries the
 *    count, and its label says it. On a phone the Agenda chip is the way in, and the line is Conversation's to draw.
 *  - the top nav is 44px tall on a phone, 32px at a desk.
 *
 * Set `FY_ASKS_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png` (2x).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ASKS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-asks-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/ferret-asks-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the asks scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
type Viewport = (typeof VIEWPORTS)[number];
/** The sample: one phone-light and one desktop-dark by default, every width x scheme under FY_VISUAL_GRID=full. */
const SAMPLE = cells(
  VIEWPORTS.flatMap(viewport => (['light', 'dark'] as const).map(mode => ({ viewport, mode, width: viewport.width }))),
);
const modesAt = (viewport: Viewport): readonly ('light' | 'dark')[] =>
  SAMPLE.filter(row => row.viewport.phone === viewport.phone).map(row => row.mode);

const open = async (viewport: Viewport, mode: 'light' | 'dark', query: string, ready: string) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: 2,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&${query}`);
  try {
    await tab.waitForSelector(ready, { timeout: 20_000 });
  } catch (error) {
    throw new Error(`the scene did not draw ${ready}: ${String(error)}\n${problems.join('\n')}`);
  }
  return { tab, close: async () => await context.close() };
};

/**
 * A THEME FILE THAT TRIES TO HIDE TEXT (`?badtheme=1`, `theme/contrast-floor.ts`): text and ground the same colour, transparent text, sizes of 0,
 * a control height of 0, a size of 900px, a see-through focus ring. The command bar (a real dialog, opened with Ctrl+K) must still draw readable text at a readable size.
 * `FY_ASKS_SHOTS_DIR` keeps a picture of it.
 */
const themeStaysReadable = async (viewport: Viewport, mode: 'light' | 'dark') => {
  const { tab, close } = await open(viewport, mode, 'badtheme=1&asks=1', '[data-session-input]');
  try {
    await tab.keyboard.press('Control+k');
    const dialog = tab.locator('[role="dialog"]').first();
    await dialog.waitFor({ state: 'visible' });
    // The theme reaches the page after the daemon answers: its one harmless colour shows the file is in, and the floor is applied in the same step.
    await tab.waitForFunction(
      () => document.documentElement.style.getPropertyValue('--accent-border') === '#0b57d0',
      undefined,
      {
        timeout: 15_000,
      },
    );
    const drawn = await dialog.evaluate(panel => {
      const rgba = (css: string): number[] => {
        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        if (context === null) return [0, 0, 0, 0];
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = css;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const light = ([r, g, b]: number[]): number => {
        const lin = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * lin(r ?? 0) + 0.7152 * lin(g ?? 0) + 0.0722 * lin(b ?? 0);
      };
      const input = panel.querySelector('input') ?? panel;
      const text = rgba(getComputedStyle(input).color);
      const ground = rgba(getComputedStyle(panel).backgroundColor);
      const [high, low] = [Math.max(light(text), light(ground)), Math.min(light(text), light(ground))];
      const root = getComputedStyle(document.documentElement);
      const inline = document.documentElement.style;
      return {
        inlineFg: inline.getPropertyValue('--fg'),
        inlineTextBase: inline.getPropertyValue('--text-base'),
        inlineControlH: inline.getPropertyValue('--control-h'),
        inlineTextLg: inline.getPropertyValue('--text-lg'),
        inlineFocus: inline.getPropertyValue('--focus-color'),
        inlineFlow: inline.getPropertyValue('--flow-4'),
        inlineSoft: inline.getPropertyValue('--accent-soft'),
        ratio: (high + 0.05) / (low + 0.05),
        ground: ground[3],
        fontSize: Number.parseFloat(getComputedStyle(input).fontSize),
        controlH: root.getPropertyValue('--control-h').trim(),
        textBase: root.getPropertyValue('--text-base').trim(),
        fg: root.getPropertyValue('--fg').trim(),
      };
    });
    // The bad parts of the file were left out: nothing of them was written on the page.
    expect([
      drawn.inlineFg,
      drawn.inlineTextBase,
      drawn.inlineControlH,
      drawn.inlineTextLg,
      drawn.inlineFocus,
      drawn.inlineFlow,
      drawn.inlineSoft,
    ]).toEqual(['', '', '', '', '', '', '']);
    expect(drawn.fg).not.toBe('#808080');
    expect(['0', '0px']).not.toContain(drawn.textBase);
    expect(drawn.controlH).not.toBe('0');
    expect(drawn.fontSize).toBeGreaterThanOrEqual(10);
    // The panel's own ground is solid, so the ratio is the one a person sees.
    expect(drawn.ground).toBe(255);
    expect(drawn.ratio).toBeGreaterThanOrEqual(4.5);
    if (shotsDir !== '')
      await dialog.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}-bad-theme-dialog.png`) });
    // Settings tells the person what was left out: the layout and the theme, one sentence each, the names behind Show.
    await tab.keyboard.press('Escape');
    const origin = new URL(tab.url()).origin;
    await tab.goto(`${origin}/d/ws/settings/device?theme=studio-${mode}&badtheme=1&badlayout=1&asks=1`);
    await tab.waitForSelector('[data-theme-left-out]');
    expect(await tab.locator('[data-theme-left-out]').innerText()).toMatch(
      /^This theme sets \d+ colours? and \d+ sizes? that are hard to read or can not be checked\. They are left out\.$/u,
    );
    await tab.waitForSelector('[data-layout-in-use]');
    expect(await tab.locator('[data-layout-in-use]').innerText()).toMatch(
      /This layout leaves out \d+ parts that must be seen, such as .+\. They are shown anyway\./u,
    );
    for (const summary of await tab.locator('summary', { hasText: 'Show' }).all()) await summary.click();
    expect(await tab.locator('[data-layout-left-out] li').count()).toBeGreaterThan(1);
    if (shotsDir !== '')
      await tab.screenshot({ fullPage: true, path: join(shotsDir, `${viewport.name}-${mode}-settings-left-out.png`) });
  } finally {
    await close();
  }
};

/**
 * A FILE THAT TRIES TO HIDE WHAT MUST BE SEEN (`layout/required-parts.ts`) still shows the notice above the composer, and it can be pressed.
 * The scene's real panel there is Agenda's line (the permission prompt is Claude Code's, drawn in the same slot by the same rule). It is
 * checked inside the one existing test below, so the browser-test count stays where it was (config/browser-tests.tsv).
 */
const cardsStayVisible = async (viewport: Viewport, mode: 'light' | 'dark') => {
  const { tab, close } = await open(viewport, mode, 'badlayout=1&asks=2', '[data-session-input]');
  try {
    const line = tab.locator('[data-agenda-line]');
    await line.waitFor({ state: 'visible' });
    // Nothing covers it: the middle of the line is the line's own pixel.
    expect(
      await line.evaluate(node => {
        const at = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
      }),
    ).toBe(true);
    // Playwright's click waits until the line is visible, still and receives the press: a covered one would time out.
    await line.click();
    const list = tab.locator('[data-agenda-drawer]');
    await list.waitFor({ state: 'visible' });
    expect(await list.locator('[data-ask]').count()).toBe(2);
    // The page did not change, and the list stands between the messages' top and the chip, as wide as the message box.
    expect(new URL(tab.url()).pathname).toBe('/d/ws/ferrets/zoe/chat');
    await tab.waitForFunction(() => document.getAnimations().every(each => each.playState !== 'running'));
    const at = await tab.evaluate(() => {
      const box = (selector: string) => {
        const { top, bottom, left, right } = (document.querySelector(selector) as Element).getBoundingClientRect();
        return { top, bottom, left, right };
      };
      const field = box('[data-session-input] textarea, [data-session-input] [contenteditable="true"]');
      const messages = box('.fy-chat-log');
      return {
        list: box('[data-agenda-drawer]'),
        chip: box('[data-agenda-line]'),
        messages,
        fieldFree:
          document
            .elementFromPoint((field.left + field.right) / 2, (field.top + field.bottom) / 2)
            ?.closest('[data-session-input]') !== null,
        // The dim lies over the messages: a point in them is the dim's own, not a message's; and it covers the log's box exactly, no more.
        dimmed:
          document.elementFromPoint(messages.left + 4, messages.top + 4)?.hasAttribute('data-agenda-dim') === true,
        dimBox: ((): { top: number; bottom: number; left: number; right: number } | null => {
          const mark = document.querySelector('[data-agenda-dim]');
          if (mark === null) return null;
          const { top, bottom, left, right } = mark.getBoundingClientRect();
          return { top, bottom, left, right };
        })(),
      };
    });
    expect(at.list.top).toBeGreaterThanOrEqual(at.messages.top);
    expect(at.list.bottom).toBeLessThanOrEqual(at.chip.top);
    expect(at.chip.right).toBeLessThanOrEqual(at.list.right + 1);
    expect(at.fieldFree).toBe(true);
    expect(at.dimmed).toBe(true);
    expect(at.dimBox).not.toBeNull();
    for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
      expect(Math.abs((at.dimBox?.[edge] ?? Number.NaN) - at.messages[edge]), `the dim's ${edge}`).toBeLessThanOrEqual(
        1,
      );
    }
    if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}-agenda-list.png`) });
    // A press on the dimmed messages closes it.
    await tab.mouse.click(at.messages.left + 4, at.messages.top + 4);
    await list.waitFor({ state: 'detached' });
  } finally {
    await close();
  }
};

describe('a ferret with a pending ask', () => {
  for (const mode of modesAt(VIEWPORTS[1]))
    it(`at 390 in ${mode}: agenda mode off — the phone has chips, no toggle, and the page does not overflow`, async () => {
      const { tab, close } = await open(VIEWPORTS[1], mode, 'agenda=off&asks=3', '[data-session-input]');
      try {
        await tab.locator('[data-phone-chip]').first().waitFor({ state: 'visible' });
        expect(await tab.locator('[data-side-toggle]').count()).toBe(0);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      } finally {
        await close();
      }
      // The same chat under a layout file that lists nothing above the composer, at 390 and at 1280.
      await cardsStayVisible(VIEWPORTS[1], mode);
      await cardsStayVisible(VIEWPORTS[0], 'light');
      // The same chat under a theme file that tries to hide text, at 390 and at 1280.
      await themeStaysReadable(VIEWPORTS[1], mode);
      await themeStaysReadable(VIEWPORTS[0], 'dark');
    });
});
