/** New ferret on a machine with projects and no ferret history, on a phone: the projects are listed, picking one fills the Folder box, and the start is exact. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/new-ferret-projects-scene.tsx', from: import.meta.dir });
const phone = { width: 390, scheme: 'light' } as const;
const FOLDER = '#fy-new-ferret-folder';
const ROWS = '[data-new-ferret-project-row]';

describe('New ferret with projects and no ferret history (phone)', () => {
  it('lists the projects, picking one fills the Folder box, and the start sends it exactly', () =>
    scene.open(phone, async (page, run) => {
      await run.goto('/?theme=studio-light');
      await page.waitForSelector(FOLDER);
      await settled(page);
      expect(await page.locator(ROWS).count(), 'two projects, two rows').toBe(2);
      const body = await page.evaluate(() => document.body.innerText);
      expect(body, 'the old picker copy is gone').not.toContain(
        'No ferret on this daemon has been started in a folder yet',
      );
      expect(body, 'the page draws no folder box of its own beside the panel').not.toContain('No recent folders');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      ).toBe(true);
      // Picking project 2 fills the box with its folder, exactly as registered (it ends in a space).
      await page.locator(ROWS).nth(1).click();
      expect(await page.locator(FOLDER).inputValue()).toBe('/fake/p2 ');
      await page.fill('#fy-new-ferret-runtime', 'claude-auto-loge');
      await page.fill('#fy-new-ferret-prompt', 'Port the page');
      await page.getByRole('button', { name: 'Create ferret' }).click();
      await page.waitForFunction(() => (window as unknown as { __navigated: string[] }).__navigated.length > 0);
      const starts = await page.evaluate(() =>
        (
          window as unknown as {
            __calls: { route: string; headers?: Record<string, string>; body: { folder?: string } }[];
          }
        ).__calls.filter(call => call.route === 'POST /v1/ferrets'),
      );
      expect(starts, 'one start').toHaveLength(1);
      expect(starts[0]?.body.folder, 'the registered path, untrimmed').toBe('/fake/p2 ');
      expect(starts[0]?.headers?.['x-fy-request-id'] ?? '', 'a request id travels with the start').not.toBe('');
      expect(run.errors).toEqual([]);
    }));
});
