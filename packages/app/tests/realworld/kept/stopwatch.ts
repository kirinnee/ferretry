/**
 * THE STOPWATCH OF A PRESS: put into the page before the document exists. {@link press} does one press and then looks at one region once per
 * drawn frame in which the page changed (a look at a long chat makes the browser lay it out, and looked at in every frame that was most of what
 * a slow phone computed: the watch measured itself); what a person waited for is read off the looks: when the first new words stood there, when nothing more was filled in,
 * how long a loader turned, and whether anything jumped after the first words.
 */
import type { Page } from 'playwright-core';

/** One look at the region that differs from the one before. */
interface Look {
  readonly at: number;
  readonly text: string;
  readonly loaders: number;
}

interface Watched {
  /** The press, on the page's own clock. */
  readonly pressedAt: number;
  /** How many drawings stood in the region, each time the number changed, until the watch ended. */
  readonly drawings: readonly { readonly at: number; readonly count: number }[];
  readonly before: string;
  readonly looks: readonly Look[];
  readonly shifts: readonly { readonly at: number; readonly value: number }[];
}

export interface Timing {
  /** The press, on the page's own clock: what the browser says of its network is laid beside it. */
  readonly pressedAt: number;
  /** Press to the first look with new words and no loader beside nothing: something to read. */
  readonly firstMs: number | null;
  /** Press to the last change of the region (figures that tick are left out). */
  readonly filledMs: number | null;
  /** Press to the wanted words, when some were named. */
  readonly wantedMs: number | null;
  /** Until when a loader was seen in the region; 0 when none was. */
  readonly loaderMs: number;
  /** Layout shift after the first words. */
  readonly shift: number;
  readonly words: string;
  /** When each drawing stood, press to frame, as `count@ms`; empty where none was looked for. */
  readonly drawn: string;
}

export interface Press {
  /** A selector to click, or an address of the app to step to as a link does. */
  readonly click?: string;
  readonly go?: string;
  /** Where the answer stands; the last visible match. */
  readonly region: string;
  readonly want?: string;
  /** What a drawing is, as a selector: when each stood there is said beside the words. */
  readonly drawings?: string;
  readonly watchMs: number;
  /** The watch ends this long after the wanted words, when given. */
  readonly settleMs?: number;
}

const install = (): void => {
  let shifts: { at: number; value: number }[] = [];
  let zero = 0;
  new PerformanceObserver(list => {
    for (const entry of list.getEntries())
      shifts.push({ at: entry.startTime - zero, value: (entry as unknown as { value: number }).value });
  }).observe({ type: 'layout-shift', buffered: true });
  const visible = (selector: string): readonly Element[] =>
    [...document.querySelectorAll(selector)].filter(each => each.getClientRects().length > 0);
  (globalThis as Record<string, unknown>).__fyPress = (given: Press): Promise<Watched> =>
    new Promise((resolve, reject) => {
      const looks: Look[] = [];
      const drawings: { at: number; count: number }[] = [];
      const read = (): { text: string; loaders: number } => {
        const region = visible(given.region).at(-1) as HTMLElement | undefined;
        if (region === undefined) return { text: '', loaders: 0 };
        const loaders = [
          ...region.querySelectorAll('[data-loading="panel"],[data-loading="page"],.fy-skeleton,[aria-busy="true"]'),
        ].filter(each => each.getClientRects().length > 0).length;
        // Where words are wanted only they matter, and `textContent` costs no layout.
        return { text: given.want === undefined ? region.innerText : (region.textContent ?? ''), loaders };
      };
      const before = read().text;
      let last = JSON.stringify(read());
      shifts = [];
      zero = performance.now();
      let changed = true;
      let found = false;
      const observer = new MutationObserver(() => {
        changed = true;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      const look = (): void => {
        const at = performance.now() - zero;
        if (given.drawings !== undefined && changed) {
          const count = visible(given.region).at(-1)?.querySelectorAll(given.drawings).length ?? 0;
          if (count !== drawings.at(-1)?.count) drawings.push({ at, count });
          if (found) changed = false;
        }
        if (changed && !found) {
          changed = false;
          const now = read();
          const said = JSON.stringify(now);
          if (said !== last) {
            last = said;
            looks.push({ at, ...now });
            found = given.want !== undefined && now.text.includes(given.want);
          }
        }
        const over = found && given.settleMs !== undefined && at > (looks.at(-1)?.at ?? 0) + given.settleMs;
        if (at < given.watchMs && !over) requestAnimationFrame(look);
        else {
          observer.disconnect();
          resolve({ pressedAt: zero, before, looks, shifts, drawings });
        }
      };
      if (given.click !== undefined) {
        const button = visible(given.click).at(-1) as HTMLElement | undefined;
        if (button === undefined) {
          reject(new Error(`nothing to press: ${given.click}`));
          return;
        }
        button.click();
      } else {
        // A plain click on a link of the app is a step of its router, as a press in a list is.
        const link = document.createElement('a');
        link.href = given.go ?? '/';
        document.querySelector('.fy-frame')?.append(link);
        link.click();
        link.remove();
      }
      requestAnimationFrame(look);
    });
};

export const openStopwatch = (page: Page): Promise<void> => page.addInitScript(install).then(() => undefined);

/** Words without the figures: "3 s ago" becoming "4 s ago" fills nothing in. */
const steady = (text: string): string =>
  text
    .replace(/\d+/gu, '#')
    .replace(/\b(?:just now|now|# ?[smhd](?: ago)?)\b/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

export const timingOf = ({ pressedAt, before, looks, shifts, drawings }: Watched, want?: string): Timing => {
  let filled: number | null = null;
  let previous = steady(before);
  for (const look of looks) {
    const text = steady(look.text);
    if (text !== previous) filled = Math.round(look.at);
    previous = text;
  }
  const first = looks.find(look => steady(look.text).length > 20 && steady(look.text) !== steady(before));
  const wanted = want === undefined ? undefined : looks.find(look => look.text.includes(want));
  const lastLoader = looks.findLastIndex(look => look.loaders > 0);
  return {
    pressedAt,
    firstMs: first === undefined ? null : Math.round(first.at),
    filledMs: filled,
    wantedMs: wanted === undefined ? null : Math.round(wanted.at),
    loaderMs: lastLoader === -1 ? 0 : Math.round(looks[lastLoader + 1]?.at ?? Number.POSITIVE_INFINITY),
    shift:
      Math.round(
        shifts.filter(each => first !== undefined && each.at > first.at).reduce((sum, each) => sum + each.value, 0) * 1e4,
      ) / 1e4,
    words: steady(looks.at(-1)?.text ?? '').slice(0, 160),
    drawn: drawings.map(each => `${String(each.count)}@${String(Math.round(each.at))}`).join(' '),
  };
};

export const press = async (page: Page, given: Press): Promise<Timing> =>
  timingOf(
    await page.evaluate(
      each => (globalThis as unknown as { __fyPress(given: Press): Promise<Watched> }).__fyPress(each),
      given,
    ),
    given.want,
  );
