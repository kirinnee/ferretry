/**
 * THE COMPOSER IS ONE CLEAN ROW AND A QUIET STATUS LINE UNDER IT, in a real browser (owner points 6 and 7, 2026-11-17: the
 * composer was "very broken" — `+` and the mic stacked, the model chip under them, `usage unknown` in the corner — and the
 * model, thinking, speed and usage belong "nicely at the bottom, not blocking or eating up space", as in v4).
 *
 * The scene (`fixtures/composer-status-scene.tsx`) is the REAL `Composer` in the chat page's column, its status line
 * holding the three readouts (model, thinking, speed) and the quota readout. At a desktop and a phone, light and dark, idle and typing:
 *
 *  - ONE ROW holds attach, the text and send (and the mic, when the scene draws Voice's panel), on one line, the text
 *    keeping most of it;
 *  - the status line sits UNDER the row (model chip, usage), never in it, and is a line high, not a block;
 *  - the status line is ONE line (the model's name gives way, never the line wrapping), at a phone too;
 *  - a subscription login shows 5h and weekly, a key login the money spent, an unknown usage "No usage data" (in words, no
 *    raw `usage unknown`);
 *  - the mic carries no offset shadow at rest, in the loud theme families too.
 *
 * Set `FY_COMPOSER_STATUS_SHOTS_DIR` to keep `<viewport>-<mode>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledSchemes = (entries: readonly Sized[], scheme: 'light' | 'dark') => {
  const picked = sampleGrid(entries);
  return (['light', 'dark'] as const).filter(each => picked.some(cell => cell.scheme === each) && each === scheme);
};
const sampledModes = (entries: readonly Sized[]): readonly ('light' | 'dark')[] =>
  (['light', 'dark'] as const).filter(mode => sampleGrid(entries).some(cell => cell.scheme === mode));
const entriesFor = <Entry extends Sized>(entries: readonly Entry[], mode: 'light' | 'dark'): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.scheme === mode && cell.width === widthOf(entry)));
};

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_COMPOSER_STATUS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-composer-status-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/composer-status-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the composer status scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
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

const open = async (
  size: (typeof WINDOWS)[number],
  mode: 'light' | 'dark',
  usage: 'known' | 'key' | 'unknown',
  style = '',
) => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    colorScheme: mode,
    deviceScaleFactor: 2,
    ...(size.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(
    `${origin}/?theme=studio-${mode}&usage=${usage}${style === '' ? '' : `&style=${style}`}${size.phone ? '&compact=1' : ''}`,
  );
  await tab.waitForSelector('[data-composer-send]');
  return { tab, close: async () => await context.close() };
};

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';

const layout = async (tab: Page) =>
  await tab.evaluate(() => {
    const rect = (query: string) => document.querySelector(query)?.getBoundingClientRect();
    const attach = rect('[data-composer-attach]');
    const mic = rect('button[aria-label="Dictate"]');
    const field = rect('.fy-composer-input-layer');
    const send = rect('[data-composer-send]');
    const row = rect('.fy-composer-row');
    const model = rect('[data-runtime-chip="model"]');
    const chips = [...document.querySelectorAll('[data-runtime-chip]')];
    const chipLabel = document.querySelector('[data-runtime-chip="model"] > span');
    const lastChip = chips.at(-1)?.getBoundingClientRect();
    const quotaBox = document.querySelector('.fy-composer-quota')?.getBoundingClientRect();
    const micEl = document.querySelector('button[aria-label="Dictate"]');
    const quota = document.querySelector('.fy-composer-quota');
    const form = rect('form.fy-composer');
    return {
      attach,
      mic,
      field,
      send,
      row,
      model,
      form,
      rowContainsModel: row !== undefined && model !== undefined && model.top >= row.top && model.bottom <= row.bottom,
      rowContainsQuota: quota !== null && row !== undefined && quota.getBoundingClientRect().top < row.bottom,
      quotaVisibleText: quota === null ? null : (quota.querySelector('[aria-hidden="true"]')?.textContent ?? ''),
      // The three readouts (model, thinking, speed) are all on screen, on one line.
      chipTexts: chips.map(chip => chip.textContent ?? ''),
      chipTops: chips.map(chip => Math.round(chip.getBoundingClientRect().top)),
      quotaTop: quotaBox === undefined ? null : Math.round(quotaBox.top),
      lastChipRight: lastChip?.right ?? 0,
      quotaPresent: document.querySelector('.fy-composer-quota') !== null,
      micShadow: micEl === null ? '' : getComputedStyle(micEl).boxShadow,
      chipClipped: chipLabel === null ? true : chipLabel.scrollWidth > chipLabel.clientWidth + 1,
      quotaWidth: quota?.getBoundingClientRect().width ?? 0,
      bodyText: document.body.innerText,
    };
  });

for (const mode of sampledModes(WINDOWS))
  describe(`the composer's row and status line (${mode})`, () => {
    for (const size of entriesFor(WINDOWS, mode))
      for (const usage of ['unknown', 'known', 'key'] as const)
        it(`at ${size.name}, usage ${usage}: one row of attach, text, send; the status line under it`, async () => {
          const { tab, close } = await open(size, mode, usage);
          try {
            const idle = await layout(tab);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${size.name}-${mode}-${usage}-idle.png`) });

            const { attach, mic, field, send, row, model, form } = idle;
            expect(attach && field && send && row && model && form).toBeTruthy();
            if (!(attach && field && send && row && model && form)) return;

            // ONE ROW: the four controls share a line (their centres within a few px) and sit left to right.
            const centres = [attach, ...(mic ? [mic] : []), field, send].map(box => box.top + box.height / 2);
            expect(Math.max(...centres) - Math.min(...centres), 'attach, text and send share one line').toBeLessThan(
              12,
            );
            if (mic) {
              expect(attach.left).toBeLessThan(mic.left);
              expect(mic.right).toBeLessThanOrEqual(field.left + 1);
            }
            expect(attach.right).toBeLessThanOrEqual(field.left + 1);
            expect(field.right).toBeLessThanOrEqual(send.left + 1);
            // Attach, mic and send are three 44px-ish controls; on a 390 phone the box still keeps a clear third.
            expect(field.width, 'the text keeps most of the row').toBeGreaterThanOrEqual(row.width * 0.4);

            // THE STATUS LINE IS UNDER THE ROW, NEVER IN IT.
            expect(idle.rowContainsModel, 'the model chip is not inside the row').toBe(false);
            expect(model.top, 'the model chip is under the row').toBeGreaterThanOrEqual(row.bottom - 1);
            expect(form.height, 'row plus ONE status line, not a block').toBeLessThan(row.height + 36);

            // The bar carries the model, the THINKING level and the SPEED, one button each.
            expect(idle.chipTexts).toEqual(['claude-opus-5-5', 'high', 'Fast']);
            expect(idle.chipClipped, 'a short model name is not cut').toBe(false);
            expect(new Set(idle.chipTops).size, 'the three readouts share one line').toBe(1);

            // ONE CALM LINE, at a phone too: the quota sits on the readouts' line, never wrapped under them.
            if (idle.quotaTop !== null)
              expect(Math.abs(idle.quotaTop - (idle.chipTops[0] ?? 0)), 'the quota shares the line').toBeLessThan(8);
            expect(idle.lastChipRight, 'the readouts stay inside the window').toBeLessThanOrEqual(size.width);

            if (usage === 'unknown') {
              expect(idle.quotaVisibleText, 'unknown usage says so in words').toBe('No usage data');
              expect(idle.bodyText).not.toMatch(/usage unknown/iu);
            } else if (usage === 'key') {
              expect(idle.quotaVisibleText).toMatch(/\$12\.40/u);
              expect(idle.quotaVisibleText).not.toMatch(/5h|wk/u);
            } else {
              expect(idle.quotaVisibleText).toMatch(/5h 12%/u);
              expect(idle.quotaVisibleText).toMatch(/wk 38%/u);
            }

            // THE MIC IS FLAT: no resting offset shadow.
            if (mic) expect(idle.micShadow, 'the mic has no resting shadow').toBe('none');

            // Typing leaves the row one row and the status line where it was.
            await tab.locator(FIELD).first().click();
            await tab.keyboard.type('Fix the login redirect, then run the tests');
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${size.name}-${mode}-${usage}-typing.png`) });
            const typing = await layout(tab);
            expect(typing.model?.top ?? 0, 'the status line stays under the row while typing').toBeGreaterThanOrEqual(
              (typing.row?.bottom ?? 0) - 1,
            );
          } finally {
            await close();
          }
        });
  });

// The loud families give a button a hard offset shadow; the row's quiet controls stay flat in all of them, resting and focused.
// B5-6: a folded Fold's cover (344px) stacks each side so the field keeps its room; a 390px phone keeps its ONE row. The Fold rule reads the
// row's CONTENT width (the screen less 32px of padding), so a threshold of 360 caught a 390px phone (358) and broke the one-row promise.
describe('the buttons stack on a folded cover and stay one row on a phone', () => {
  for (const [width, direction] of [
    [344, 'column'],
    [390, 'row'],
    [412, 'row'],
  ] as const)
    it(`at ${width}px each side is a ${direction}`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      try {
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=studio-light&usage=unknown&compact=1`);
        await tab.waitForSelector('[data-composer-send]');
        const seen = await tab.evaluate(() =>
          [...document.querySelectorAll('.fy-composer-dock')].map(dock => getComputedStyle(dock).flexDirection),
        );
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every(each => each === direction)).toBe(true);
      } finally {
        await context.close();
      }
    });
});

describe('the mic carries no heavy shadow in the loud theme families', () => {
  for (const [style, mode] of [
    ['genz', 'light'],
    ['neo', 'light'],
    ['pixel', 'light'],
    ['exaggerated', 'dark'],
    ['antiposh', 'light'],
  ] as const)
    it(`in the ${style} look (${mode}), at rest and with keyboard focus`, async () => {
      const theme = style;
      const { tab, close } = await open(WINDOWS[1], mode, 'known', style);
      try {
        const shadowOf = async () =>
          await tab.evaluate(
            () => getComputedStyle(document.querySelector('button[aria-label="Dictate"]') as Element).boxShadow,
          );
        expect(await shadowOf(), 'resting').toBe('none');
        await tab.keyboard.press('Tab');
        await tab.locator('button[aria-label="Dictate"]').focus();
        await tab.keyboard.press('Shift+Tab');
        await tab.keyboard.press('Tab');
        const focused = await shadowOf();
        // A focus band inside the control is allowed; a stacked OFFSET shadow (a non-inset layer) is the heavy blob.
        expect(focused === 'none' || !focused.split(/,(?![^(]*\))/u).some(layer => !layer.includes('inset'))).toBe(
          true,
        );
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `390-${theme}-mic-focus.png`) });
      } finally {
        await close();
      }
    });
});

// L207a: the loud Antiposh look uppercases every control; a model's name is a name, not a shout, and capitals take more of a
// phone's width than the chip has, so fewer letters would show before the ellipsis.
describe('the model chip keeps the model name as it is written', () => {
  for (const mode of sampledModes(WINDOWS))
    for (const size of entriesFor(WINDOWS, mode))
      it(`antiposh, ${mode}, ${size.name}: mixed case beside the context and quota readouts`, async () => {
        const { tab, close } = await open(size, mode, 'known', 'antiposh');
        try {
          const seen = await tab.evaluate(() => {
            const model = document.querySelector('[data-runtime-chip="model"]') as HTMLElement;
            const label = model.querySelector('span') as HTMLElement;
            return {
              chip: getComputedStyle(model).textTransform,
              label: getComputedStyle(label).textTransform,
              shown: label.textContent,
              quota: document.querySelector('.fy-composer-quota') !== null,
            };
          });
          expect(seen.quota, 'the quota readout is beside it').toBe(true);
          expect(seen.chip, 'the chip is not uppercased').toBe('none');
          expect(seen.label, 'the name is not uppercased').toBe('none');
          expect(seen.shown).toBe('claude-opus-5-5');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${size.name}-${mode}-antiposh-chip.png`) });
        } finally {
          await close();
        }
      });
});

// L7b: the keyboard opening on a phone steps the readouts aside, and the model chip went with them; the reader who wants a
// different model mid-sentence had to close the keyboard (and lose their place) to reach it.
describe('the model chip stays while the phone keyboard is open', () => {
  for (const mode of sampledSchemes([390], 'light'))
    it(`${mode}: the chip is on screen under the draft, the draft is intact, the other readouts step aside`, async () => {
      const { tab, close } = await open(WINDOWS[1], mode, 'known');
      try {
        await tab.locator(FIELD).first().click();
        await tab.keyboard.type('Fix the login redirect');
        await tab.evaluate(() => {
          document.documentElement.dataset.keyboard = 'open';
        });
        const seen = await tab.evaluate(() => {
          const visible = (query: string) => {
            const el = document.querySelector<HTMLElement>(query);
            if (el === null) return false;
            const box = el.getBoundingClientRect();
            return (
              box.width > 0 && box.height > 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth
            );
          };
          const field = document.querySelector<HTMLTextAreaElement | HTMLElement>(
            '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]',
          );
          return {
            model: visible('[data-runtime-chip="model"]'),
            effort: visible('[data-runtime-chip="effort"]'),
            speed: visible('[data-runtime-chip="speed"]'),
            quota: visible('.fy-composer-quota'),
            draft: field instanceof HTMLTextAreaElement ? field.value : (field?.textContent ?? ''),
            chipHeight: document.querySelector('[data-runtime-chip="model"]')?.getBoundingClientRect().height ?? 0,
          };
        });
        expect(seen.model, 'the model chip is still there').toBe(true);
        expect(seen.draft, 'the draft is intact').toBe('Fix the login redirect');
        expect(seen.effort, 'thinking steps aside').toBe(false);
        expect(seen.speed, 'speed steps aside').toBe(false);
        expect(seen.quota, 'the quota steps aside').toBe(false);
        // It opens: a real tap on it is not swallowed.
        await tab.locator('[data-runtime-chip="model"]').click();
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `390-${mode}-keyboard-chip.png`) });
      } finally {
        await close();
      }
    });
});
