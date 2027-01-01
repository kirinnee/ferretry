/**
 * WHAT A PERSON WAITS FOR AFTER A PRESS ON ANOTHER CHAT, looked at once per drawn frame: when its first words stand, when the newest words
 * stand, when those are in sight, and when nothing moves any more. Put into the page before its document exists, so a page that is loaded
 * anew is watched from its first moment too.
 */
import type { Page } from 'playwright-core';

export interface Switched {
  /** Press (or the start of the load) to: the chat's first words, its newest words, those in sight, the last time they or the chat's height moved. */
  readonly first: number | null;
  readonly words: number | null;
  readonly sight: number | null;
  readonly still: number | null;
  /** How often the newest words stood at another height after they were in sight. */
  readonly moves: number;
  /** Each of those steps: when, where the newest words stood, how tall the chat was. */
  readonly steps: readonly string[];
  /** Long tasks of the page until the newest words, and until it stood still, ms. */
  readonly busyWords: number;
  readonly busyStill: number;
}

interface Wish {
  readonly go?: string;
  readonly want: string;
  /** Whose chat it is: the one left behind stands for a moment longer. */
  readonly ferret: string;
  readonly watchMs: number;
}

const install = (): void => {
  const tasks: { at: number; ms: number }[] = [];
  new PerformanceObserver(list => {
    for (const each of list.getEntries()) tasks.push({ at: each.startTime, ms: each.duration });
  }).observe({ type: 'longtask', buffered: true });
  const watch = (wish: Wish, zero: number): Promise<Switched> =>
    new Promise(resolve => {
      let first: number | null = null;
      let words: number | null = null;
      let sight: number | null = null;
      let still: number | null = null;
      let moves = 0;
      const steps: string[] = [];
      let newest: Element | undefined;
      let stood = '';
      let changed = true;
      const observer = new MutationObserver(() => {
        changed = true;
      });
      const region = (): HTMLElement | undefined =>
        [...document.querySelectorAll<HTMLElement>('.fy-transcript-content')].filter(each => each.closest('[data-session-id]')?.getAttribute('data-session-id') === wish.ferret && each.getClientRects().length > 0).at(-1);
      const find = (within: HTMLElement): Element | undefined => {
        const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
          if ((node.textContent ?? '').includes(wish.want)) return node.parentElement ?? undefined;
        return undefined;
      };
      const look = (): void => {
        const at = performance.now() - zero;
        if (document.body !== null && !watching) {
          watching = true;
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        }
        const box = changed || newest !== undefined ? region() : undefined;
        if (box !== undefined && words === null && changed) {
          changed = false;
          const text = box.textContent ?? '';
          if (first === null && text.length > 60) first = at;
          if (text.includes(wish.want)) words = at;
        }
        if (box !== undefined && words !== null) {
          if (newest === undefined || !newest.isConnected) newest = find(box);
          const scroller = box.closest<HTMLElement>('.fy-transcript') ?? box;
          const edge = scroller.getBoundingClientRect();
          const rect = newest?.getBoundingClientRect();
          if (rect !== undefined && rect.height > 0) {
            if (sight === null && rect.top >= edge.top - 1 && rect.bottom <= Math.min(edge.bottom, innerHeight) + 1) sight = at;
            const stands = `${String(Math.round(rect.top))} ${String(scroller.scrollHeight)}`;
            if (stands !== stood) {
              if (sight !== null && still !== null && stands.split(' ')[0] !== stood.split(' ')[0]) moves += 1;
              still = at;
              steps.push(`${String(Math.round(at))}:${String(Math.round(rect.top))}/${String(scroller.scrollHeight)}`);
              stood = stands;
            }
          }
        }
        if (at < wish.watchMs) requestAnimationFrame(look);
        else {
          observer.disconnect();
          const whole = (each: number | null): number | null => (each === null ? null : Math.round(each));
          const busy = (until: number | null): number =>
            Math.round(tasks.reduce((sum, task) => sum + Math.max(0, Math.min(zero + (until ?? wish.watchMs), task.at + task.ms) - Math.max(zero, task.at)), 0));
          resolve({ first: whole(first), words: whole(words), sight: whole(sight), still: whole(still), moves, steps, busyWords: busy(words), busyStill: busy(still) });
        }
      };
      let watching = false;
      if (wish.go !== undefined) {
        const link = document.createElement('a');
        link.href = wish.go;
        document.querySelector('.fy-frame')?.append(link);
        link.click();
        link.remove();
      }
      requestAnimationFrame(look);
    });
  const mine = globalThis as unknown as { __fySwitch: (wish: Wish) => Promise<Switched>; __fyLoaded?: Promise<Switched> };
  mine.__fySwitch = wish => watch(wish, performance.now());
  const asked = sessionStorage.getItem('fy-watch-load');
  if (asked !== null) {
    sessionStorage.removeItem('fy-watch-load');
    mine.__fyLoaded = watch(JSON.parse(asked) as Wish, 0);
  }
};

export const openSwitchWatch = (page: Page): Promise<void> => page.addInitScript(install).then(() => undefined);

/** A press on a link to the chat, from wherever the page stands. */
export const switchTo = async (page: Page, wish: Wish): Promise<Switched> =>
  await page.evaluate(each => (globalThis as unknown as { __fySwitch: (wish: Wish) => Promise<Switched> }).__fySwitch(each), wish);

/** The chat's own address, loaded anew. */
export const loadAt = async (page: Page, url: string, wish: Wish): Promise<Switched> => {
  await page.evaluate(each => sessionStorage.setItem('fy-watch-load', each), JSON.stringify(wish));
  await page.goto(url);
  return await page.evaluate(() => (globalThis as unknown as { __fyLoaded: Promise<Switched> }).__fyLoaded);
};
