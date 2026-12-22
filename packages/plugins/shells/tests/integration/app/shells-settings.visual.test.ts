/**
 * THE SHELLS SETTINGS TAB in a real browser over fake data: the Remove button lines up on every shell row whatever the
 * build badge says (and nothing wraps awkwardly on a phone), and each Add-form label sits beside its own input.
 *
 * Set `FY_SHELLS_SETTINGS_SHOTS_DIR` to keep `<viewport>-<scheme>-shells.png`.
 */
import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { cells, settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

const visual = visualScene({
  entry: 'fixtures/shells-settings-scene.tsx',
  from: import.meta.dir,
  shots: 'SHELLS_SETTINGS',
});

const shotsDir = process.env.FY_SHELLS_SETTINGS_SHOTS_DIR ?? '';

/** `panel` is how wide Settings' panel really is at that window (496 at 768, 724 at 1280, the screen at 390). */
const VARIANTS = [
  { name: '1280', width: 1_280, height: 900, panel: 724, phone: false },
  { name: '768', width: 768, height: 900, panel: 496, phone: false },
  { name: '390', width: 390, height: 900, panel: 390, phone: true },
] as const;

describe('The Shells Settings tab', () => {
  for (const variant of cells(VARIANTS.flatMap(v => (['dark', 'light'] as const).map(scheme => ({ ...v, scheme })))))
    for (const scheme of (['dark', 'light'] as const).filter(item => item === variant.scheme))
      it(`lines Remove up on every row and keeps each label by its input (${variant.name}, ${scheme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: variant.width, height: variant.height },
          colorScheme: scheme,
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
        });
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        try {
          await page.goto(`${origin}/?theme=studio-${scheme}&panel=${variant.panel}`);
          await page.waitForSelector('[data-shell="rust-lab"]');
          const rows = await page.evaluate(() =>
            [...document.querySelectorAll('[data-shell]')].map(row => {
              const box = (text: string) => {
                const found = [...row.querySelectorAll('button')].find(button => button.textContent === text);
                const rect = found?.getBoundingClientRect();
                return { left: rect?.left ?? -1, top: rect?.top ?? -1 };
              };
              return { remove: box('Remove'), build: box('Build'), again: box('Resolve again') };
            }),
          );
          expect(rows).toHaveLength(3);
          for (const row of rows) {
            expect(row.remove.left, 'Remove is on the same x on every row').toBeCloseTo(rows[0]?.remove.left ?? 0, 0);
            expect(row.build.left, 'so is Build').toBeCloseTo(rows[0]?.build.left ?? 0, 0);
            expect(row.remove.top, 'the three actions share one line').toBe(row.build.top);
            expect(row.again.top).toBe(row.build.top);
          }
          const fields = await page.evaluate(() =>
            [...document.querySelectorAll('[data-testid="shells-add"] [data-setting-row]')]
              .map(row => {
                const label = row.querySelector('.fy-sh-label span')?.getBoundingClientRect();
                const control = row.querySelector('input, select, [data-select-box]')?.getBoundingClientRect();
                return label === undefined || control === undefined
                  ? undefined
                  : {
                      gapX: control.left - label.right,
                      gapY: control.top - label.bottom,
                      sameLine: control.left > label.right,
                    };
              })
              .filter(field => field !== undefined),
          );
          expect(fields.length).toBeGreaterThanOrEqual(3);
          for (const field of fields) {
            if (field?.sameLine === true)
              expect(field.gapX, 'a label is within a short step of its input').toBeLessThanOrEqual(190);
            else expect(field?.gapY, 'a stacked label is right above its input').toBeLessThanOrEqual(12);
          }
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
          if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${variant.name}-${scheme}-shells.png`) });
        } finally {
          await context.close();
        }
      }, 60_000);

  // r11 S3a: "Made from" is the app's SelectBox, not the browser's select.
  for (const variant of cells(VARIANTS.flatMap(v => (['dark', 'light'] as const).map(scheme => ({ ...v, scheme })))))
    for (const scheme of (['dark', 'light'] as const).filter(item => item === variant.scheme))
      it(`"Made from" is a SelectBox (no native select; ${variant.phone ? 'a centred dialog' : 'a listbox under it, or a dialog in a narrow panel'}) and picking a flake reveals the flake fields (${variant.name}, ${scheme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: variant.width, height: variant.height },
          colorScheme: scheme,
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
        });
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        try {
          await page.goto(`${origin}/?theme=studio-${scheme}&panel=${variant.panel}`);
          await page.waitForSelector('[data-shell="rust-lab"]');
          expect(await page.locator('[data-testid="shells-add"] select').count(), 'no native select').toBe(0);
          const box = page.locator('[role="combobox"][aria-label="Made from"]');
          await box.scrollIntoViewIfNeeded();
          expect((await box.innerText()).trim()).toBe('A package list');
          expect(await page.getByText('Floating', { exact: true }).count()).toBe(0);
          await box.click();
          await settled(page);
          const open = await page.evaluate(() => {
            const panel = document.querySelector('[role="dialog"], [data-select-popover]') as HTMLElement | null;
            const at = panel?.getBoundingClientRect();
            return at === undefined || panel === null
              ? null
              : {
                  dialog: panel.getAttribute('role') === 'dialog',
                  dx: Math.abs(at.left + at.width / 2 - innerWidth / 2),
                  dy: Math.abs(at.top + at.height / 2 - innerHeight / 2),
                  options: panel.querySelectorAll('[role="option"]').length,
                  inside: at.left >= 0 && at.right <= innerWidth,
                };
          });
          expect(open?.options).toBe(2);
          expect(open?.inside, 'the list is inside the window').toBe(true);
          if (open?.dialog === true) {
            expect(open.dx, 'the dialog is centred across').toBeLessThanOrEqual(8);
            expect(open.dy, 'the dialog is centred down').toBeLessThanOrEqual(8);
          }
          if (variant.phone) expect(open?.dialog, 'a phone gets the dialog').toBe(true);
          if (shotsDir !== '')
            await page.screenshot({ path: join(shotsDir, `${variant.name}-${scheme}-made-from-open.png`) });
          await page.locator('[role="option"]', { hasText: 'A flake reference' }).click();
          expect((await box.innerText()).trim()).toBe('A flake reference');
          // The same state change a native select made: the row is now a flake reference, with its Floating switch.
          await page.getByText('Flake reference', { exact: true }).first().waitFor();
          expect(await page.getByText('Floating', { exact: true }).count()).toBe(1);

          // The adoption proof: submit the flake through Resolve and Add and read what the fake client was sent.
          const sent = async (route: string) =>
            page.evaluate(
              wanted =>
                (window as unknown as { __calls: { route: string; body?: unknown }[] }).__calls.filter(
                  call => call.route === wanted,
                ),
              route,
            );
          expect(await sent('POST /v1/shells/preview'), 'nothing is resolved before the owner asks').toHaveLength(0);
          await page.getByRole('textbox', { name: 'Name', exact: true }).fill('my-flake');
          await page.getByRole('textbox', { name: 'Flake reference', exact: true }).fill('github:me/shells/abc#web');
          await page.getByRole('switch', { name: 'Floating' }).click();
          await page.getByRole('button', { name: 'Resolve and look' }).click();
          await page.locator('[data-testid="shells-preview"]').waitFor();
          const expected = { name: 'my-flake', item: { flake: 'github:me/shells/abc#web', floating: true } };
          expect(await sent('POST /v1/shells/preview'), 'Resolve sent the flake the owner picked and typed').toEqual([
            { route: 'POST /v1/shells/preview', body: expected },
          ]);
          expect(await sent('POST /v1/shells'), 'resolving adds nothing').toHaveLength(0);
          await page.getByRole('button', { name: 'Add it' }).click();
          await page.locator('[data-testid="shells-note"]').waitFor();
          expect(await sent('POST /v1/shells'), 'Add sent the same flake request').toEqual([
            { route: 'POST /v1/shells', body: expected },
          ]);
          expect(await page.locator('[data-testid="shells-note"]').innerText()).toContain('Added my-flake.');
        } finally {
          await context.close();
        }
      }, 60_000);
});
