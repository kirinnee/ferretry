/**
 * SETTINGS › UPDATES, in a real browser over fixed fake data (`fixtures/updates-settings-scene.tsx`): the "This app"
 * group names the build this browser runs and says whether it matches the machine — matching, newer, older or unknown —
 * and none of it overflows the screen at phone and desktop width.
 *
 * Set `FY_UPDATES_SETTINGS_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({
  entry: 'fixtures/updates-settings-scene.tsx',
  from: import.meta.dir,
  shots: 'UPDATES_SETTINGS',
});

const shotsDir = process.env.FY_UPDATES_SETTINGS_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1440', width: 1_440, height: 900, phone: false },
] as const;

/** The machine runs 4.28.0; each state is one build this browser could be running. */
const STATES = [
  { name: 'match', app: '4.28.0', version: '4.28.0', badge: 'Matches this machine' },
  { name: 'newer', app: '4.30.0', version: '4.30.0', badge: 'Newer than this machine' },
  { name: 'older', app: '4.27.0', version: '4.27.0', badge: 'Older than this machine' },
  { name: 'unknown', app: undefined, version: 'Unknown', badge: 'Unknown' },
] as const;

describe('Settings › Updates › This app, drawn in a browser', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v =>
      (['light', 'dark'] as const).map(mode => ({ ...v, mode, scheme: mode.endsWith('dark') ? 'dark' : 'light' })),
    ),
  ))
    for (const mode of (['light', 'dark'] as const).filter(item => item === viewport.mode))
      for (const state of STATES)
        it(`names the build and says how it stands against the machine (${viewport.name}, ${mode}, ${state.name})`, async () => {
          const context = await (await sharedChromium()).newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: mode,
            deviceScaleFactor: viewport.phone ? 2 : 1,
            ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
          });
          const origin = visual.origin();
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${mode}${state.app === undefined ? '' : `&app=${state.app}`}`);
          await tab.waitForSelector('[data-scene="ready"]');
          if (shotsDir !== '')
            await tab.screenshot({
              path: join(shotsDir, `${viewport.name}-${mode}-${state.name}.png`),
              fullPage: true,
            });
          const measured = await tab.evaluate(() => {
            const group = document.querySelector<HTMLElement>('[data-setting-group="This app"]');
            const rows = [...(group?.querySelectorAll<HTMLElement>('[data-setting-row]') ?? [])].map(row => ({
              name: row.getAttribute('data-setting-row'),
              text: row.textContent ?? '',
              right: row.getBoundingClientRect().right,
              controlsRight: row.querySelector('[data-setting-controls]')?.getBoundingClientRect().right ?? 0,
            }));
            return { rows, width: window.innerWidth, scroll: document.documentElement.scrollWidth };
          });
          expect(measured.rows.map(row => row.name)).toEqual(['Version', 'Match']);
          expect(measured.rows[0]?.text).toContain(state.version);
          expect(measured.rows[1]?.text).toContain(state.badge);
          expect(measured.scroll, 'the page does not scroll sideways').toBeLessThanOrEqual(measured.width);
          for (const row of measured.rows)
            expect(row.controlsRight, `${row.name} keeps its control on screen`).toBeLessThanOrEqual(measured.width);
          await context.close();
        });
});
