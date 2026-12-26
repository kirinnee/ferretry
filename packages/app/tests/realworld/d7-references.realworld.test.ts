/**
 * D7: EVERY REFERENCE CAN BE PRESSED WHEREVER ITS WORDS ARE. One text names every kind once (`fixtures/d7-daemon.ts`, made-up names only) and is put
 * into an open agenda item and a topic's page; the real app, the fake machine, Paint dark, 390 x 844.
 *
 * Asserted: each kind a place can prove is a link and nothing covers it; and a press that has no address of its own (a file) opens its tab where it
 * is SEEN: the item sheet is gone and the Files tab is the one on show. A reference to a thing the machine does not hold stays text (`:kai` is proved by
 * the ferret list, so it is a link here; the unknown names are not in the text on purpose).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'D7_REFERENCES',
});

const KINDS = ['agent', 'file', 'task', 'attention', 'topic', 'project', 'skill', 'surface'];

const linkedKinds = (page: import('puppeteer-core').Page) =>
  page.evaluate(() => {
    const refs = [...document.querySelectorAll('[data-fy-reference]')];
    return refs
      .filter(el => {
        const box = el.getBoundingClientRect();
        if (box.width === 0) return false;
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top !== null && (el === top || el.contains(top));
      })
      .map(el => (el.getAttribute('data-fy-reference') ?? '').split(':')[0] ?? '');
  });

describe('D7 references at 390', () => {
  it('an open item and a topic page link every kind they can prove', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      for (const path of ['/d/ws/agenda/zoe/A60', '/d/ws/topic/A40']) {
        await run.goto(`${path}?theme=watercolour-dark&style=paint`);
        await page.waitForTimeout(3500);
        await settled(page, { within: 30_000 }).catch(() => undefined);
        const seen = new Set(await linkedKinds(page));
        for (const kind of KINDS) expect(seen.has(kind), `${path}: ${kind} is a link`).toBe(true);
      }
    }));

  it('a file pressed in an open item shows the Files tab with the item gone', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=watercolour-dark&style=paint');
      await page.waitForTimeout(3000);
      await run.goto('/d/ws/agenda/zoe/A60?theme=watercolour-dark&style=paint');
      await page.waitForTimeout(3500);
      await settled(page, { within: 30_000 }).catch(() => undefined);
      const at = await page.evaluate(() => {
        const el = [...document.querySelectorAll('[data-fy-reference^="file"]')].find(each => {
          const box = each.getBoundingClientRect();
          const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return box.width > 0 && top !== null && (each === top || each.contains(top));
        }) as HTMLElement | undefined;
        if (el === undefined) return null;
        el.scrollIntoView({ block: 'center' });
        const box = el.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      expect(at, 'a file link is on screen').not.toBeNull();
      await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
      await page.waitForTimeout(1500);
      const after = await page.evaluate(() => ({
        sheet: document.querySelector('[role="dialog"][aria-label="Agenda"]') !== null,
        tabs: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab =>
          (tab.textContent ?? '').trim(),
        ),
      }));
      expect(after.sheet, 'the item sheet is gone').toBe(false);
      expect(
        after.tabs.some(name => name.startsWith('Files')),
        `Files is on show: ${after.tabs.join(',')}`,
      ).toBe(true);
    }));
});
