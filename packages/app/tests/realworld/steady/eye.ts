/**
 * THE EYE OF THE STEADY-PAGE WALK: put into the page BEFORE the document exists, it looks once per drawn frame and keeps every
 * change of what a person would see move or be told: where the message box, the chat's head and the last message stand, how many
 * first-read loaders turn, and which connection words are on screen. The browser's own layout-shift entries are kept beside it.
 *
 * It also stands in for the two things a test browser cannot do like a phone: being out of sight (`visibilityState`) and a clock
 * that went on while the page slept (`ahead`).
 */
import type { Page } from 'playwright-core';

/** One look: `at` is ms since the last {@link mark}; a place is `null` while the thing is not on the page. */
export interface Look {
  readonly at: number;
  readonly boxTop: number | null;
  readonly boxBottom: number | null;
  readonly headTop: number | null;
  readonly lastTop: number | null;
  readonly loaders: number;
  readonly words: readonly string[];
}

export interface Seen {
  readonly looks: readonly Look[];
  readonly shifts: readonly { readonly at: number; readonly value: number }[];
}

/** Every way the app says that it is not, or not yet, connected. */
const SAYS =
  '[^.\\n]*(?:Reconnecting|Connecting|connecting|Not connected|is offline|has not answered|Can.t reach|can.t reach|As of |Offline|Try again|closed\\.)[^.\\n]*';

const install = (says: string): void => {
  const RealDate = Date;
  let ahead = 0;
  let sight: 'visible' | 'hidden' = 'visible';
  class ShiftedDate extends RealDate {
    constructor(...given: unknown[]) {
      if (given.length === 0) super(RealDate.now() + ahead);
      else super(...(given as [number]));
    }
    static override now(): number {
      return RealDate.now() + ahead;
    }
  }
  (globalThis as { Date: unknown }).Date = ShiftedDate;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => sight });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => sight === 'hidden' });

  const words = new RegExp(says, 'gu');
  let zero = performance.now();
  let looks: unknown[] = [];
  let shifts: { at: number; value: number }[] = [];
  let last = '';
  let ticks = 0;
  setInterval(() => {
    ticks += 1;
  }, 100);
  const top = (selector: string, which: 'top' | 'bottom' = 'top'): number | null => {
    const all = [...document.querySelectorAll(selector)].filter(each => each.getClientRects().length > 0);
    const found = all[all.length - 1];
    return found === undefined ? null : Math.round(found.getBoundingClientRect()[which] * 10) / 10;
  };
  let text = '';
  let dirty = true;
  const look = (): void => {
    requestAnimationFrame(look);
    if (document.body === null) return;
    if (dirty) {
      dirty = false;
      text = document.body.innerText;
    }
    const seen = {
      boxTop: top('form.fy-composer'),
      boxBottom: top('form.fy-composer', 'bottom'),
      headTop: top('[data-ferret-header]'),
      lastTop: top('.fy-transcript-content .fy-message'),
      loaders: [...document.querySelectorAll('[data-loading="panel"],[data-loading="page"],.fy-skeleton')].filter(
        each => each.getClientRects().length > 0,
      ).length,
      words: [...new Set(text.match(words) ?? [])].map(each => each.trim().slice(0, 120)),
    };
    const now = JSON.stringify(seen);
    if (now === last) return;
    last = now;
    looks.push({ at: Math.round(performance.now() - zero), ...seen });
  };
  requestAnimationFrame(look);
  new MutationObserver(() => {
    dirty = true;
  }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
  new PerformanceObserver(list => {
    for (const entry of list.getEntries())
      shifts.push({
        at: Math.round(entry.startTime - zero),
        value: Math.round((entry as unknown as { value: number }).value * 1e5) / 1e5,
      });
  }).observe({ type: 'layout-shift', buffered: true });
  (globalThis as Record<string, unknown>).__fyEye = {
    mark: () => {
      zero = performance.now();
      looks = [];
      shifts = [];
      last = '';
      dirty = true;
    },
    read: () => ({ looks, shifts }),
    ticks: () => ticks,
    hide: () => {
      sight = 'hidden';
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    },
    show: (addMs: number) => {
      ahead += addMs;
      sight = 'visible';
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    },
  };
};

interface Eye {
  mark(): void;
  read(): Seen;
  ticks(): number;
  hide(): void;
  show(addMs: number): void;
}
type WithEye = { readonly __fyEye: Eye };

export const openEye = (page: Page): Promise<void> => page.addInitScript(install, SAYS).then(() => undefined);
export const mark = (page: Page): Promise<void> =>
  page.evaluate(() => (globalThis as unknown as WithEye).__fyEye.mark());
export const seen = (page: Page): Promise<Seen> =>
  page.evaluate(() => (globalThis as unknown as WithEye).__fyEye.read());
export const ticks = (page: Page): Promise<number> =>
  page.evaluate(() => (globalThis as unknown as WithEye).__fyEye.ticks());
export const hide = (page: Page): Promise<void> =>
  page.evaluate(() => (globalThis as unknown as WithEye).__fyEye.hide());
export const show = (page: Page, addMs: number): Promise<void> =>
  page.evaluate(ms => (globalThis as unknown as WithEye).__fyEye.show(ms), addMs);

/** What a case comes down to: how far each thing travelled while it was on the page, the shift, and every word with its time. */
export interface Verdict {
  readonly boxMoved: number;
  readonly headMoved: number;
  readonly lastMoved: number;
  readonly boxGoneMs: number;
  readonly shift: number;
  readonly loaders: number;
  readonly said: readonly { readonly from: number; readonly to: number; readonly words: string }[];
}

const travelled = (values: readonly (number | null)[]): number => {
  const there = values.filter((value): value is number => value !== null);
  return there.length === 0 ? 0 : Math.round((Math.max(...there) - Math.min(...there)) * 10) / 10;
};

export const verdictOf = ({ looks, shifts }: Seen, endMs: number): Verdict => {
  const until = (index: number): number => looks[index + 1]?.at ?? endMs;
  const said = new Map<string, { from: number; to: number }>();
  let boxGoneMs = 0;
  for (const [index, look] of looks.entries()) {
    if (look.boxTop === null) boxGoneMs += until(index) - look.at;
    for (const words of look.words) {
      const known = said.get(words);
      if (known === undefined) said.set(words, { from: look.at, to: until(index) });
      else known.to = until(index);
    }
  }
  return {
    boxMoved: Math.max(travelled(looks.map(look => look.boxTop)), travelled(looks.map(look => look.boxBottom))),
    headMoved: travelled(looks.map(look => look.headTop)),
    lastMoved: travelled(looks.map(look => look.lastTop)),
    boxGoneMs,
    shift: Math.round(shifts.reduce((sum, each) => sum + each.value, 0) * 1e4) / 1e4,
    loaders: Math.max(0, ...looks.map(look => look.loaders)),
    said: [...said].map(([words, span]) => ({ ...span, words })),
  };
};
