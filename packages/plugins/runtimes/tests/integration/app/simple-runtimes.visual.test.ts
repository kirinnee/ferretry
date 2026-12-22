/**
 * O8-9 in a real browser: a ready login is a runtime, and the builder is a short "Advanced" form.
 *
 * The scene (`fixtures/simple-runtimes-scene.tsx`) is the REAL New ferret page with the REAL picker over a fake daemon
 * that has FOUR ready Claude logins and no runtime anybody made, and the REAL Advanced form. At a phone and a desktop,
 * light and dark:
 *
 *  - the runtime field New ferret draws lists one runtime per ready login (open list: four rows under Claude), one already
 *    chosen, and shows no "no runtime" notice;
 *  - the Advanced form is Login, Profile (with the model it starts on) and Name, with Create, nothing wider than the window;
 * *
 * Set `FY_O89_SHOTS_DIR` to keep `<window>-<mode>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_O89_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-simple-runtimes-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/simple-runtimes-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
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

const WINDOWS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
/** The sampled cells: one phone-light and one desktop-dark by default, all of them under FY_VISUAL_GRID=full. */
const CELLS = cells(
  WINDOWS.flatMap(size => (['light', 'dark'] as const).map(mode => ({ size, mode, width: size.width }))),
);
/** The sizes one scheme runs in the sample (and the phone's own scheme). */
const sizesFor = (mode: 'light' | 'dark') => CELLS.filter(cell => cell.mode === mode).map(cell => cell.size);
const PHONE_MODES = CELLS.filter(cell => cell.size.phone).map(cell => cell.mode);

const openScene = async (
  size: (typeof WINDOWS)[number],
  mode: 'light' | 'dark',
  query: string,
  /** A narrow window under a MOUSE (a desktop window dragged narrow): the pointer is not coarse, so the touch floor does not apply. */
  mouse = false,
) => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    colorScheme: mode,
    deviceScaleFactor: size.phone ? 2 : 1,
    ...(size.phone && !mouse ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${origin}/?theme=studio-${mode}&${query}`);
  await tab.waitForSelector('[data-scene-ready]');
  return { tab, close: async () => await context.close() };
};

const shot = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}.png`), fullPage: true });
};

const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    window: window.innerWidth,
  }));
  expect(widths.scroll, 'nothing wider than the window').toBeLessThanOrEqual(widths.window);
};

for (const mode of ['light', 'dark'] as const)
  describe(`one runtime per ready login (${mode})`, () => {
    for (const size of sizesFor(mode)) {
      it(`at ${size.name}: New ferret has a runtime chosen already, from four ready logins, and no empty notice`, async () => {
        const { tab, close } = await openScene(size, mode, 'view=new&logins=4');
        try {
          await tab.waitForSelector('[data-chosen-runtime]');
          await settled(tab);
          expect(await tab.locator('[data-new-ferret-no-accounts]').count()).toBe(0);
          expect(await tab.locator('[data-chosen-runtime]').textContent()).toBe('Chosen: atomi');
          await shot(tab, `${size.name}-${mode}-new-ferret`);
          await tab.locator('[aria-labelledby="fy-new-ferret-runtime-label"], #fy-new-ferret-runtime').first().click();
          await settled(tab);
          await shot(tab, `${size.name}-${mode}-new-ferret-list-open`);
          const text = (await tab.locator('body').textContent()) ?? '';
          for (const name of ['atomi', 'llm1', 'llm2', 'personal']) expect(text).toContain(name);
          await noSideways(tab);
        } finally {
          await close();
        }
      });

      it(`at ${size.name}: the Advanced form shows Login first, in plain words, with the rest under one More`, async () => {
        const { tab, close } = await openScene(size, mode, 'view=advanced&logins=4&codex=1');
        try {
          await tab.waitForSelector('[data-add-runtime-credential-select]');
          await settled(tab);
          await shot(tab, `${size.name}-${mode}-advanced`);
          // Login, then the one "More" that holds the new-login block, sign-in and Profile.
          expect(await tab.locator('[data-add-runtime-more]').count()).toBe(1);
          expect(
            await tab.locator('[data-add-runtime-more]').evaluate(element => (element as HTMLDetailsElement).open),
          ).toBe(false);
          expect(await tab.locator('#add-runtime-name').count()).toBe(0);
          expect(await tab.locator('[data-add-runtime-profile-select]').isVisible()).toBe(false);
          const first = (await tab.locator('[data-add-runtime]').innerText()).replaceAll('\n', ' ');
          // The login reads as words (never its stored id), and no id is drawn anywhere on the form.
          expect(first).toContain('Claude · Claude.ai sign-in (atomi)');
          expect(await tab.locator('[data-add-runtime-id]').count()).toBe(0);
          for (const slug of ['ferretry-claude', 'ferretry-codex', 'codex-ferretry-codex', 'claude-ferretry-claude'])
            expect(first).not.toContain(slug);
          await tab.locator('[data-add-runtime-more] summary').click();
          await settled(tab);
          await shot(tab, `${size.name}-${mode}-advanced-more`);
          expect(await tab.locator('[data-add-runtime-profile-select]').isVisible()).toBe(true);
          await tab.locator('[data-add-runtime-profile-select] [role="combobox"]').click();
          await settled(tab);
          await shot(tab, `${size.name}-${mode}-advanced-more-profiles`);
          const labels = await tab.locator('[role="option"] [data-label]').allTextContents();
          expect(labels).toContain('Ferretry standard for Claude');
          expect(labels.filter(label => label.startsWith('ferretry-'))).toEqual([]);
          // The profiles an import makes are words too, never claude-default / codex-default.
          expect(labels).toContain('Your Claude setup');
          expect(labels.filter(label => /^(claude|codex)-default/u.test(label))).toEqual([]);
          expect((await tab.locator('[role="listbox"]').innerText()).includes('claude-default')).toBe(false);
          await tab.keyboard.press('Escape');
          expect(await tab.locator('[data-change-submit]').count()).toBeGreaterThan(0);
          await noSideways(tab);
        } finally {
          await close();
        }
      });
    }
  });

// O12 S2: a person's own terminal sign-in is named honestly, models read as their catalog says them, and no id is printed.
for (const mode of ['light', 'dark'] as const)
  describe(`runtime words on a terminal sign-in (${mode})`, () => {
    for (const size of sizesFor(mode)) {
      it(`at ${size.name}: the Login picker shows the human name only, and "Starts on" says the catalog's label`, async () => {
        const { tab, close } = await openScene(size, mode, 'view=advanced&logins=2&codex=1&host=1');
        try {
          await tab.waitForSelector('[data-add-runtime-credential-select]');
          await tab.locator('[data-add-runtime-credential-select] [role="combobox"]').click();
          await settled(tab);
          await shot(tab, `${size.name}-${mode}-s2-login-picker`);
          const list = await tab.locator('[role="listbox"]').innerText();
          expect(list).toContain('Claude · signed in on this machine (atomi)');
          expect(list).not.toMatch(/\bid (atomi|llm1|codex-personal)\b/u);
          expect(await tab.locator('[role="option"] .fy-sb__hint').count()).toBe(0);
          await tab.keyboard.press('Escape');
          expect(await tab.locator('[data-add-runtime-login-sub]').innerText()).toContain(
            'Uses the sign-in on this machine',
          );
          await tab.locator('[data-add-runtime-more] summary').click();
          await settled(tab);
          expect(await tab.locator('[data-add-runtime-model]').innerText()).toBe('Starts on Opus 5.5');
          await shot(tab, `${size.name}-${mode}-s2-advanced-more`);
          await noSideways(tab);
        } finally {
          await close();
        }
      });

      it(`at ${size.name}: New ferret and Runtimes name the model, and say the terminal sign-in is used, never ready`, async () => {
        const picker = await openScene(size, mode, 'view=new&logins=1&codex=1&host=1');
        try {
          await picker.tab.waitForSelector('[data-chosen-runtime]');
          await picker.tab
            .locator('[aria-labelledby="fy-new-ferret-runtime-label"], #fy-new-ferret-runtime')
            .first()
            .click();
          await settled(picker.tab);
          await shot(picker.tab, `${size.name}-${mode}-s2-new-ferret-list`);
          const list = await picker.tab.locator('[role="listbox"]').innerText();
          expect(list).toContain('Opus 5.5');
          expect(list).toContain('uses the sign-in on this machine');
          expect(list).not.toContain('claude-opus-5-5');
          expect(list).not.toMatch(/\bready\b/iu);
          await noSideways(picker.tab);
        } finally {
          await picker.close();
        }
        const tabView = await openScene(size, mode, 'view=runtimes&logins=1&codex=1&host=1');
        try {
          await tabView.tab.waitForSelector('[data-runtime-details]');
          await settled(tabView.tab);
          await shot(tabView.tab, `${size.name}-${mode}-s2-runtimes`);
          const text = (await tabView.tab.locator('[data-runtime-details]').allInnerTexts()).join(' ');
          expect(text).toContain('Opus 5.5');
          expect(text).toContain('GPT-6.1 Sol');
          expect(text).not.toContain('claude-opus-5-5');
          expect(text).not.toContain('gpt-6.1-sol');
          const page = await tabView.tab.locator('body').innerText();
          expect(page).toMatch(/uses the sign-in on this machine/iu);
          expect(page).not.toMatch(/\bready\b/iu);
          await noSideways(tabView.tab);
        } finally {
          await tabView.close();
        }
      });
    }
  });

// L84c: the Catalog's "Try again" is a 44px target on a phone-wide window under a mouse too (a status region, not an alert).
for (const mode of PHONE_MODES)
  it(`at 390 under a mouse (${mode}): a catalog read failure's Try again is at least 44px tall`, async () => {
    const phone = WINDOWS[1];
    const { tab, close } = await openScene(phone, mode, 'view=failed', true);
    try {
      await tab.waitForSelector('[data-catalog-retry]');
      const height = await tab
        .locator('[data-catalog-retry]')
        .evaluate(element => element.getBoundingClientRect().height);
      expect(height).toBeGreaterThanOrEqual(44);
      await shot(tab, `390-${mode}-catalog-retry`);
      await noSideways(tab);
    } finally {
      await close();
    }
  });

// L268: an enabled runtime whose login needs sign-in says so in words on its row, not by a hollow ring alone.
for (const { size, mode } of CELLS)
  it(`at ${size.name} (${mode}): a runtime that needs sign-in says so in words on its row`, async () => {
    const { tab, close } = await openScene(size, mode, 'view=runtimes&logins=1&codex=1&signin=1');
    try {
      await tab.waitForSelector('[data-runtime-row="codex-personal"]');
      await settled(tab);
      const row = tab.locator('[data-runtime-row="codex-personal"]');
      expect((await row.innerText()).replaceAll('\n', ' ')).toContain('Needs sign-in');
      const readyRow = tab.locator('[data-runtime-row="atomi"]');
      expect(await readyRow.innerText()).not.toContain('Needs sign-in');
      await shot(tab, `${size.name}-${mode}-runtime-needs-sign-in`);
      await noSideways(tab);
    } finally {
      await close();
    }
  });
