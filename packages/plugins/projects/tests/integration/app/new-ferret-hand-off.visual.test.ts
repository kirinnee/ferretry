/**
 * O9-9 fix round, in a real browser: Projects' REAL "where it works" panel inside Ferrets' REAL `NewFerretPage` (no
 * stand-in on either side, `fixtures/new-ferret-real-scene.tsx`).
 *
 *  1. The path a start SENDS is always the one the visible mode SHOWS: a folder picked under Folder is not sent while
 *     Project says "Choose a project".
 *  2. On a desktop the project dropdown is a real dialog: opening it puts focus on its search box, Escape closes it and
 *     focus is back on the trigger (a keyboard test; the Folder finder's Browse… behaves the same).
 *
 * Fake daemon, no network. Set `FY_O9_9_FIX_SHOTS_DIR` to keep `<viewport>-<scheme>-<shot>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { probeToolbar, STYLES } from './fixtures/explorer-toolbar.ts';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_O9_9_FIX_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-o9-9-fix-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/new-ferret-real-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
type Viewport = (typeof VIEWPORTS)[number];
/** The sampled cells: one phone-light and one desktop-dark by default, all four under FY_VISUAL_GRID=full. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ viewport, scheme, width: viewport.width })),
  ),
);
const DESKTOP_SCHEMES = CELLS.filter(cell => !cell.viewport.phone).map(cell => cell.scheme);
const PHONE_SCHEMES = CELLS.filter(cell => cell.viewport.phone).map(cell => cell.scheme);

interface Recorded {
  route: string;
  headers: Record<string, string> | undefined;
  body: unknown;
}
const startsOf = (tab: Page): Promise<Recorded[]> =>
  tab.evaluate(() =>
    (window as unknown as { __calls: Recorded[] }).__calls.filter(call => call.route === 'POST /v1/ferrets'),
  );
const folderOf = (start: Recorded | undefined): string | undefined =>
  (start?.body as { folder?: string } | undefined)?.folder;

const TRIGGER = '[data-where-project-trigger]';
const FOLDER_BOX = '[data-new-ferret-where-folder] input';

const withTab = async (
  viewport: Viewport,
  scheme: 'light' | 'dark',
  style: string,
  run: (tab: Page, shot: (name: string) => Promise<void>) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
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
  tab.setDefaultTimeout(10_000);
  try {
    await tab.goto(`${origin}/?theme=studio-${scheme}&style=${style}`);
    await tab.waitForSelector(TRIGGER);
    // The recent folders come from the ferret list the page reads once; wait until the page has them.
    await tab.waitForFunction(() =>
      (window as unknown as { __calls: { route: string }[] }).__calls.some(call => call.route === 'GET /v1/ferrets'),
    );
    await settled(tab);
    const shot = async (name: string): Promise<void> => {
      if (shotsDir !== '') {
        await settled(tab);
        const path = (suffix: string): string =>
          join(shotsDir, `${viewport.name}-${scheme}-${style}-${name}${suffix}.png`);
        // The window, never `fullPage`: a full-page capture on a phone context drops its touch emulation, so everything after it
        // (and the picture itself) drew the controls at desktop size, under 44 px, which they are not on a real phone.
        await tab.screenshot({ path: path('') });
        // The page scrolls inside its own frame: a second frame brings Create ferret and its hint into view.
        await tab.getByRole('button', { name: 'Create ferret' }).scrollIntoViewIfNeeded();
        await settled(tab);
        await tab.screenshot({ path: path('-create') });
      }
    };
    await run(tab, shot);
  } finally {
    await context.close();
  }
};

const fillRest = async (tab: Page): Promise<void> => {
  await tab.fill('#fy-new-ferret-runtime', 'claude-auto-loge');
  await tab.fill('#fy-new-ferret-prompt', 'Port the page');
};
const createButton = (tab: Page) => tab.getByRole('button', { name: 'Create ferret' });
const modeButton = (tab: Page, name: 'Folder' | 'Project') => tab.getByRole('radio', { name, exact: true });
const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'no sideways scroll').toBeLessThanOrEqual(widths.client);
};

describe('New ferret: the path a start sends is the one the visible mode shows', () => {
  for (const { viewport, scheme } of CELLS)
    it(`a Recent folder does not ride along under Project, and each mode keeps its own pick (${viewport.name}, ${scheme})`, () =>
      withTab(viewport, scheme, 'studio', async (tab, shot) => {
        await fillRest(tab);
        expect(await modeButton(tab, 'Project').getAttribute('aria-checked'), 'opens on Project').toBe('true');

        // Folder: a Recent folder that is NOT a project.
        await modeButton(tab, 'Folder').click();
        await tab.locator('[data-where-recent-folder="/fake/scratch"]').click();
        expect(await tab.locator(FOLDER_BOX).inputValue()).toBe('/fake/scratch');
        expect(await createButton(tab).isEnabled(), 'a folder is chosen, so a start is possible').toBe(true);
        await shot('folder-picked');

        // Project: it says "Choose a project", so Create must not send the folder from the other mode.
        await modeButton(tab, 'Project').click();
        expect(await tab.locator(TRIGGER).textContent()).toContain('Choose a project');
        expect(await createButton(tab).isEnabled(), 'nothing is chosen under Project, so Create is off').toBe(false);
        // The line that explains the off button speaks of where it works, not of a folder box that Project mode does not show.
        expect(await tab.locator('#fy-new-ferret-create-blocker').textContent(), 'the blocker fits Project mode').toBe(
          'Choose where the agent works first.',
        );
        await noSideways(tab);
        await shot('project-nothing-chosen');
        expect(await startsOf(tab), 'nothing was started').toHaveLength(0);

        // Back on Folder: its own pick is restored.
        await modeButton(tab, 'Folder').click();
        expect(await tab.locator(FOLDER_BOX).inputValue(), 'Folder restores its own pick').toBe('/fake/scratch');
        expect(await createButton(tab).isEnabled()).toBe(true);
        await shot('folder-restored');

        // Project again: pick one, start: the project's folder is what is sent.
        await modeButton(tab, 'Project').click();
        await tab.locator(TRIGGER).click();
        await tab.locator('[data-switch-row="site"] button[title]').click();
        expect(await tab.locator(TRIGGER).textContent()).toContain('site');
        await shot('project-picked');
        await createButton(tab).click();
        await tab.waitForFunction(() => (window as unknown as { __navigated: string[] }).__navigated.length > 0);
        const starts = await startsOf(tab);
        expect(starts, 'one start').toHaveLength(1);
        expect(folderOf(starts[0]), 'the project shown is the folder sent').toBe('/fake/site');
      }));

  it('switching back to Project restores that mode’s own project, and Folder keeps what it showed', () =>
    withTab(VIEWPORTS[0], 'light', 'studio', async tab => {
      await tab.locator(TRIGGER).click();
      await tab.locator('[data-switch-row="api"] button[title]').click();
      expect(await tab.locator(TRIGGER).textContent()).toContain('api');
      await modeButton(tab, 'Folder').click();
      await tab.locator('[data-where-recent-folder="/fake/notes"]').click();
      await modeButton(tab, 'Project').click();
      expect(await tab.locator(TRIGGER).textContent(), 'the project picked earlier is back').toContain('api');
      await modeButton(tab, 'Folder').click();
      expect(await tab.locator(FOLDER_BOX).inputValue()).toBe('/fake/notes');
    }));
});

describe('New ferret on a desktop: the project dropdown is a keyboard-usable dialog', () => {
  for (const scheme of DESKTOP_SCHEMES)
    it(`Enter opens it onto the search box, Escape closes it and focus returns to the trigger (${scheme})`, () =>
      withTab(VIEWPORTS[0], scheme, 'studio', async (tab, shot) => {
        const active = () =>
          tab.evaluate(() => {
            const element = document.activeElement;
            return {
              inside: element?.closest('[role="dialog"]') !== null && element?.closest('[role="dialog"]') !== undefined,
              trigger: element?.hasAttribute('data-where-project-trigger') ?? false,
            };
          });
        await tab.locator(TRIGGER).focus();
        await tab.keyboard.press('Enter');
        const dialog = tab.getByRole('dialog', { name: 'Switch project' });
        await dialog.waitFor();
        expect(await tab.locator(TRIGGER).getAttribute('aria-expanded')).toBe('true');
        expect((await active()).inside, 'focus moved into the dialog').toBe(true);
        await shot('project-open-focused');

        // Typing goes to the search box, and Escape from there closes the dialog.
        await tab.locator('[data-switch-search]').focus();
        await tab.keyboard.type('si');
        expect(await tab.locator('[data-switch-row]').count()).toBe(1);
        await tab.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        expect(await tab.locator(TRIGGER).getAttribute('aria-expanded')).toBe('false');
        expect((await active()).trigger, 'focus is back on the trigger').toBe(true);

        // It opens again with a clean search, and a keyboard pick returns focus to the trigger too.
        await tab.keyboard.press('Enter');
        await dialog.waitFor();
        expect(await tab.locator('[data-switch-search]').inputValue(), 'a fresh search').toBe('');
        await tab.locator('[data-switch-search]').focus();
        await tab.keyboard.press('Tab');
        await tab.keyboard.press('Enter');
        await dialog.waitFor({ state: 'detached' });
        expect((await active()).trigger, 'focus is back on the trigger after a pick').toBe(true);
        // The shared sheet lists All by name, so the first row after the search is api.
        expect(await tab.locator(TRIGGER).textContent()).toContain('api');
      }));

  it('Browse… opens the folder finder as a dialog too: Escape closes it and focus returns to Browse…', () =>
    withTab(VIEWPORTS[0], 'light', 'studio', async tab => {
      await modeButton(tab, 'Folder').click();
      const browse = tab.locator('[data-where-browse]');
      await browse.focus();
      await tab.keyboard.press('Enter');
      const dialog = tab.getByRole('dialog', { name: 'Choose a folder' });
      await dialog.waitFor();
      expect(await dialog.evaluate(element => element.contains(document.activeElement)), 'focus is inside').toBe(true);
      await tab.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      expect(await browse.evaluate(element => element === document.activeElement), 'focus is back on Browse…').toBe(
        true,
      );
    }));
});

/** Every button, text box and disclosure on the page that is smaller than a 44 px touch target, as `name WxH`. */
const smallControls = (tab: Page): Promise<string[]> =>
  tab.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button, summary, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"])',
      ),
    ]
      .map(element => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.width < 43.5 || box.height < 43.5))
      .map(
        ({ element, box }) =>
          `${(element.textContent ?? '').trim().slice(0, 20) || element.id || element.tagName} ${Math.round(box.width)}x${Math.round(box.height)}`,
      ),
  );

describe('New ferret on a phone: every control is a 44 px touch target, and the project sheet can be closed', () => {
  for (const scheme of PHONE_SCHEMES)
    it(`the form's controls and the project sheet's are all at least 44 px, and its Close button closes it (390, ${scheme})`, () =>
      withTab(VIEWPORTS[1], scheme, 'studio', async (tab, shot) => {
        // The proof only counts on a touch screen: the scene must say so, or the 44 px floor never applies.
        expect(await tab.evaluate(() => matchMedia('(pointer: coarse)').matches), 'a coarse pointer').toBe(true);
        await fillRest(tab);
        await tab.locator(TRIGGER).click();
        await tab.locator('[data-switch-row]').first().waitFor();
        await settled(tab);
        // The bottom sheet also has a scrim button with this label; the header's × is the visible one.
        const close = tab.locator('[data-project-switch="sheet"] button[aria-label="Close the project switcher"]');
        const closeBox = await close.boundingBox();
        expect(closeBox?.width ?? 0, 'a visible Close, as wide as a finger').toBeGreaterThanOrEqual(43.5);
        expect(closeBox?.height ?? 0).toBeGreaterThanOrEqual(43.5);
        expect(await smallControls(tab), 'every control, sheet open').toEqual([]);
        await shot('sheet-open');
        await close.click();
        await tab.locator('[data-switch-row]').first().waitFor({ state: 'hidden' });
        expect(await smallControls(tab), 'every control of the form').toEqual([]);
        await shot('form-controls');
        await noSideways(tab);
      }));
});

/** Neumorphism first (its bigger controls and gaps are what overflowed a phone): the sample takes it in both cells. */
const BROWSE_ROWS = cells(
  [...STYLES]
    .sort((a, b) => Number(b === 'neumorphism') - Number(a === 'neumorphism'))
    .flatMap(look => CELLS.map(cell => ({ ...cell, look }))),
  { sample: ['look'] },
);

describe('New ferret: Browse… opens the folder finder, whose toolbar fits the screen in every style', () => {
  for (const { viewport, scheme, look: style } of BROWSE_ROWS)
    it(`keeps every toolbar control on screen at a 44x44 touch size (${viewport.name}, ${scheme}, ${style})`, () =>
      withTab(viewport, scheme, style, async (tab, shot) => {
        await modeButton(tab, 'Folder').click();
        await tab.locator('[data-where-browse]').click();
        await tab.getByRole('dialog', { name: 'Choose a folder' }).waitFor();
        await tab.waitForSelector('[data-explorer-toolbar]');
        await shot('browse');
        const probe = await tab.evaluate(probeToolbar);
        expect(probe.lastRight, 'every control is on screen').toBeLessThanOrEqual(probe.viewport);
        expect(probe.clippedLeft, 'nothing is cut off on the left').toBe(false);
        expect(probe.scrollOverflow, 'no sideways scroll').toBeLessThanOrEqual(0);
        expect(probe.small, 'every control is a 44x44 touch target on a phone').toEqual([]);
      }));
});

/** A tab on the same scene with extra query switches (`twins=1`, `slow=1`) and no wait for the panel to settle. */
const openScene = async (
  viewport: Viewport,
  scheme: 'light' | 'dark',
  switches: string,
  run: (tab: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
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
  tab.setDefaultTimeout(20_000);
  try {
    await tab.goto(`${origin}/?theme=studio-${scheme}&style=studio&${switches}`);
    await run(tab);
  } finally {
    await context.close();
  }
};
const snap = async (tab: Page, viewport: Viewport, scheme: string, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await settled(tab);
  await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`) });
};

describe('New ferret: a folder-only project is told apart by a short path, never the whole temp directory', () => {
  for (const { viewport, scheme } of CELLS)
    it(`two like-named projects stay distinguishable, the full path rides in the tooltip (${viewport.name}, ${scheme})`, () =>
      openScene(viewport, scheme, 'twins=1', async tab => {
        await tab.waitForSelector(TRIGGER);
        await tab.locator(TRIGGER).click();
        const rows = tab.locator('[data-switch-row]');
        await rows.first().waitFor();
        const lines = await rows.evaluateAll(list =>
          list.map(row => ({
            line: row.querySelector('button[title] > span:first-of-type > span:last-child')?.textContent ?? '',
            title: row.querySelector('button[title]')?.getAttribute('title') ?? '',
          })),
        );
        expect(
          lines.map(row => row.line),
          'no raw temp prefix in a row',
        ).toEqual(['…/run-a/site', '…/run-b/site']);
        expect(
          lines.map(row => row.title),
          'the full path is the tooltip',
        ).toEqual(['/tmp/claude-1000/run-a/site', '/tmp/claude-1000/run-b/site']);
        await snap(tab, viewport, scheme, 'twins-open');
        await rows.nth(1).locator('button[title]').click();
        const chip = tab.locator(TRIGGER);
        expect(await chip.textContent(), 'the chip shows the short suffix').toContain('…/run-b/site');
        expect(await chip.textContent(), 'and not the temp prefix').not.toContain('claude-1000');
        expect(
          await chip.locator('span[title]').getAttribute('title'),
          'the chip carries the full path as its tooltip',
        ).toBe('/tmp/claude-1000/run-b/site');
        await snap(tab, viewport, scheme, 'twins-chip');
      }));
});

describe('New ferret: Folder | Project stays pending through a slow registry read', () => {
  for (const { viewport, scheme } of CELLS)
    it(`the first visible toggle already has its final value (${viewport.name}, ${scheme})`, () =>
      openScene(viewport, scheme, 'slow=1', async tab => {
        // The page gives up waiting after ten seconds and draws the form; the registry has still not answered.
        await tab.waitForSelector('#fy-new-ferret-prompt', { timeout: 18_000 });
        await tab.waitForSelector('[data-new-ferret-where-reading]');
        expect(await tab.locator('[data-new-ferret-where-switch]').count(), 'no toggle yet').toBe(0);
        expect(await tab.getByRole('radio', { name: 'Folder', exact: true }).count(), 'no Folder radio').toBe(0);
        await snap(tab, viewport, scheme, 'slow-reading');
        const belowOf = (): Promise<number> =>
          tab.locator('#fy-new-ferret-prompt').evaluate(element => element.getBoundingClientRect().top);
        const before = await belowOf();
        await tab.evaluate(() => (window as unknown as { __release: () => void }).__release());
        await tab.locator('[data-new-ferret-where-switch]').waitFor();
        expect(await modeButton(tab, 'Project').getAttribute('aria-checked'), 'the first toggle is Project').toBe(
          'true',
        );
        expect(await modeButton(tab, 'Folder').getAttribute('aria-checked')).toBe('false');
        expect(
          Math.abs((await belowOf()) - before),
          'the controls below do not jump when the read lands',
        ).toBeLessThanOrEqual(2);
        await snap(tab, viewport, scheme, 'slow-read');
        await tab.locator(TRIGGER).click();
        await tab.locator('[data-switch-row="site"] button[title]').click();
        expect(await tab.locator(TRIGGER).textContent()).toContain('site');
        expect(
          Math.abs((await belowOf()) - before),
          'the controls below stay in place after picking a project',
        ).toBeLessThanOrEqual(2);
      }));
});
