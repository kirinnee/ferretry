/** A task's spec on a phone is Durian hypermedia: a table, a proved reference that is a real address, a terminal part and a fence that stays code. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/work-prose-scene.tsx', from: import.meta.dir });

describe('Work text drawn by Durian hypermedia (phone)', () => {
  it('draws a task spec with a table, a reference and a fence, and a modified click on the reference is the browser’s own', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&scene=task');
      await page.waitForSelector('[data-section="brief"] .fy-hm table');
      const doc = page.locator('[data-section="brief"]');
      expect(await doc.innerText()).toContain('Misses');
      expect(await doc.locator('[data-dh-part="terminal"]').count()).toBe(1);
      expect(await doc.locator('pre', { hasText: '"kind":"svg"' }).count(), 'the fence stays code').toBe(1);
      const reference = doc.locator('a[data-fy-reference]').first();
      expect(await reference.getAttribute('href')).toBe('/d/scene-machine/task/F4');
      const prevented = await reference.evaluate(link => {
        const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
        link.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(prevented, 'a modified click is never taken').toBe(false);
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
