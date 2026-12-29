/**
 * D7: EVERY REFERENCE CAN BE PRESSED WHEREVER ITS WORDS ARE. One text names every kind once (`fixtures/d7-daemon.ts`, made-up names only) and is put
 * into an open agenda item and a topic's page; the real app, the fake machine, Paint dark, 390 x 844.
 *
 * Asserted: each kind a place can prove is a link and nothing covers it; and a press that has no address of its own (a file) opens its tab where it
 * is SEEN: the item sheet is gone and the Files tab is the one on show. A reference to a thing the machine does not hold stays text (`:kai` is proved by
 * the ferret list, so it is a link here; the unknown names are not in the text on purpose).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'D7_REFERENCES',
});

const KINDS = ['agent', 'file', 'task', 'attention', 'topic', 'project', 'skill', 'surface'];

const linkedKinds = (page: Page) =>
  page.evaluate(() => {
    const refs = [...document.querySelectorAll('[data-fy-reference]')];
    return refs
      .filter(el => {
        // A link below the fold is not covered: bring it into view first, as a press does.
        el.scrollIntoView({ block: 'center' });
        // The first line of a link that wraps: the middle of the whole box can be over another line of words.
        const box = el.getClientRects()[0] ?? el.getBoundingClientRect();
        if (box.width === 0) return false;
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top !== null && (el === top || el.contains(top));
      })
      .map(el => (el.getAttribute('data-fy-reference') ?? '').split(':')[0] ?? '');
  });

describe('D7 references at 390', () => {
  it('an open item, a topic (first tab and own tab) and a task page link all nine kinds', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      // The topic is read twice: its first tab (what every topic opens on) and its own tab `page:notes`; then a task's page.
      for (const path of [
        '/d/ws/agenda/zoe/A60',
        '/d/ws/topic/A40',
        '/d/ws/topic/A40?tab=page:notes',
        '/d/ws/task/F12',
      ]) {
        await run.goto(`${path}${path.includes('?') ? '&' : '?'}theme=watercolour-dark&style=paint`);
        await page.waitForTimeout(3500);
        await settled(page, { within: 30_000 }).catch(() => undefined);
        const seen = new Set(await linkedKinds(page));
        // All nine kinds are links on the topic's tabs too: :ferret and @file prove through Ferrets' fleet reader, in the lead's own folder.
        const wanted = KINDS;
        for (const kind of wanted) expect(seen.has(kind), `${path}: ${kind} is a link`).toBe(true);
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
        after.tabs.some(name => name.startsWith('Files') || name.includes('guard.ts')),
        `Files is on show: ${after.tabs.join(',')}`,
      ).toBe(true);
    }));

  it('a terminal pressed in the chat itself adds no history step and shows its tab', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=watercolour-dark&style=paint');
      await page.waitForTimeout(3500);
      await settled(page, { within: 30_000 }).catch(() => undefined);
      const before = await page.evaluate(() => history.length);
      const at = await page.evaluate(() => {
        const el = [...document.querySelectorAll('[data-fy-reference^="surface"]')].find(each =>
          (each.textContent ?? '').includes('terminal'),
        ) as HTMLElement | undefined;
        if (el === undefined) return null;
        el.scrollIntoView({ block: 'center' });
        const box = el.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      expect(at, 'a terminal link is on screen in the chat').not.toBeNull();
      await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
      await page.waitForTimeout(1500);
      const after = await page.evaluate(() => ({
        steps: history.length,
        path: location.pathname,
        tabs: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab =>
          (tab.textContent ?? '').trim(),
        ),
      }));
      expect(after.steps, 'the chat is not added to the history again').toBe(before);
      expect(after.path.endsWith('/ferrets/zoe/chat'), after.path).toBe(true);
      expect(
        after.tabs.some(name => name.toLowerCase().includes('terminal') || name.includes('dev')),
        after.tabs.join(','),
      ).toBe(true);
    }));

  it("a :ferret and an @file pressed on a topic page: the ferret opens its chat, the file stands open in Files beside the lead's chat", () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      const press = async (kind: string) => {
        await run.goto('/d/ws/topic/A40?theme=watercolour-dark&style=paint');
        await page.waitForTimeout(3500);
        await settled(page, { within: 30_000 }).catch(() => undefined);
        const at = await page.evaluate((wanted: string) => {
          const el = [...document.querySelectorAll('[data-fy-reference]')].find(each =>
            (each.getAttribute('data-fy-reference') ?? '').startsWith(wanted),
          ) as HTMLElement | undefined;
          if (el === undefined) return null;
          el.scrollIntoView({ block: 'center' });
          const box = el.getClientRects()[0] ?? el.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }, kind);
        expect(at, `a ${kind} link is on the topic's first tab`).not.toBeNull();
        await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
        await page.waitForTimeout(2500);
        // A bare chat of a ferret with questions opens its first item by itself (173b): the press lands on the chat, the item stands over it.
        // X shows the chat, and the chat stays the chat; the rows below then read the chat as before.
        if (new URL(page.url()).pathname.includes('/agenda/')) {
          await page.keyboard.press('Escape');
          await page.waitForURL(/\/ferrets\/[^/]+\/chat$/u, { timeout: 15_000 });
          await page.waitForTimeout(3500);
          expect(new URL(page.url()).pathname, 'it does not open again').toMatch(/\/ferrets\/[^/]+\/chat$/u);
        }
        return page.evaluate(() => ({
          path: location.pathname,
          tabs: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab =>
            (tab.textContent ?? '').trim(),
          ),
        }));
      };
      const agent = await press('agent');
      expect(agent.path, 'the ferret named opens its own chat').toBe('/d/ws/ferrets/kai/chat');
      const file = await press('file');
      expect(file.path.endsWith('/ferrets/zoe/chat'), file.path).toBe(true);
      expect(
        file.tabs.some(name => name.startsWith('Files') || name.includes('guard.ts')),
        file.tabs.join(','),
      ).toBe(true);
    }));
});
