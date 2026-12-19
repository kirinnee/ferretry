/**
 * THE IN-PAGE EYE for the chat rows. One script, installed into the chat page BEFORE the person acts, that watches the words
 * a run cares about without touching the app: a `MutationObserver` (exact moments) and an animation-frame loop (what is on
 * screen each frame) over the page's own text. It sets no flag the app reads and calls nothing the app owns.
 *
 *   - "on screen" = a text node holding the run's unique words, NOT inside the composer (its form, and its field even while
 *     the field is disabled for a send), whose element is visible and inside the viewport: the message, never the draft in the box;
 *   - the TAP is the `click` on the Send button (captured on the document, before the app's own handler);
 *   - the BOX is empty when the composer's field (the live editor, a `contenteditable`) holds nothing after the tap;
 *   - the words show first as a row of the queue panel (`li[data-queue-row]`, its status line is the label), then as the chat's
 *     own message with a receipt (`data-send-receipt`'s name, its chip, its note): both are "the sent words on screen";
 *   - the LEDGER TICK is the first frame the bubble's foot carries the daemon's record (`data-send-fate`).
 *
 * Every time is `performance.now()` in the page, except `seen` (reply words), which is `Date.now()`: the host clock the rig's
 * own `Date.now()` for "the ferret wrote the line" is read from (one machine, one clock).
 */
import type { Page } from 'playwright-core';

/** What the page hands back about one send. Times are ms after the TAP unless the name says epoch. */
export interface SendSamples {
  readonly tapped: boolean;
  /** First frame the words were on screen as a message; undefined = never. */
  readonly shownAt: number | undefined;
  /** Total time the words were NOT on screen after they first were, up to `endAt`. */
  readonly goneMs: number;
  /** First time the composer's field was empty after the tap. */
  readonly boxEmptyAt: number | undefined;
  /** First time the bubble's foot carried the daemon's record. */
  readonly settledAt: number | undefined;
  /** First time the bubble's receipt said the machine's own record has it as delivered (data-send-fate="delivered"); undefined = never. */
  readonly deliveredAt: number | undefined;
  /** Each change of the bubble's receipt words, in order. */
  readonly labels: readonly { readonly at: number; readonly label: string }[];
  /** How long the page watched after the tap. */
  readonly endAt: number;
}

/** The receipt words as a run reads them: each change once, in order ("Saved on this device → Sending → Delivered"). */
export const labelSequence = (labels: readonly { readonly label: string }[]): string => {
  const words: string[] = [];
  for (const { label } of labels) if (label !== '' && words[words.length - 1] !== label) words.push(label);
  return words.length === 0 ? 'no receipt was shown' : words.join(' → ');
};

/**
 * Folds the page's frame-by-frame samples into the numbers of one send. Pure, so the arithmetic is tested without a browser:
 * `frames` are `{ at, shown }` in time order from the tap; the time between two frames is charged to the state of the FIRST
 * (the state the person saw until the next paint). `until` is where the sum stops (the ledger tick, or the end of the watch).
 */
export const goneTime = (
  frames: readonly { readonly at: number; readonly shown: boolean }[],
  until: number,
): number => {
  let gone = 0;
  let seenOnce = false;
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index] as { at: number; shown: boolean };
    if (frame.at >= until) break;
    if (frame.shown) seenOnce = true;
    const next = frames[index + 1]?.at ?? until;
    if (seenOnce && !frame.shown) gone += Math.min(next, until) - frame.at;
  }
  return gone;
};

/** The probe the page runs. Plain JavaScript on purpose: it is serialised into the page (no imports, no types at runtime). */
const installProbe = ({
  sendToken,
  capMs,
  waitDelivered,
}: {
  sendToken: string | null;
  capMs: number;
  waitDelivered: boolean;
}): void => {
  interface Frame {
    at: number;
    shown: boolean;
  }
  const w = window as unknown as Record<string, unknown>;
  const state = {
    sendToken,
    tapAt: undefined as number | undefined,
    shownAt: undefined as number | undefined,
    boxEmptyAt: undefined as number | undefined,
    settledAt: undefined as number | undefined,
    deliveredAt: undefined as number | undefined,
    labels: [] as { at: number; label: string }[],
    frames: [] as Frame[],
    watch: [] as string[],
    seen: {} as Record<string, number>,
    done: false,
    endAt: 0,
  };
  const field = (): HTMLElement | null => document.querySelector('[data-live-editor], textarea');
  const emptyField = (box: HTMLElement): boolean =>
    box instanceof HTMLTextAreaElement
      ? box.value === ''
      : box.hasAttribute('data-empty') || (box.textContent ?? '').trim() === '';
  const outside = (node: Node): HTMLElement | null => {
    const element = node.parentElement;
    if (element === null || element.closest('form, textarea, input, [contenteditable], [data-live-editor]') !== null)
      return null;
    return element;
  };
  /** The element holding `token` as shown text, if it is visible (and, for `inView`, inside the viewport). A reply is "shown" once it is drawn: a long one scrolls the lines above it out of view. */
  const find = (token: string, inView: boolean): HTMLElement | null => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.nodeValue === null || !node.nodeValue.includes(token)) continue;
      const element = outside(node);
      if (element === null) continue;
      if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) continue;
      const box = element.getBoundingClientRect();
      if (box.height <= 0 || box.width <= 0) continue;
      if (inView && (box.bottom <= 0 || box.top >= window.innerHeight)) continue;
      return element;
    }
    return null;
  };
  const rowOf = (element: HTMLElement): HTMLElement =>
    (element.closest(
      'li[data-queue-row], article[data-transcript-kind], [data-ledger-placement], .kt-bubble-row, .fy-message',
    ) as HTMLElement | null) ?? element;
  const labelOf = (row: HTMLElement): string => {
    // Until the daemon's record has it, the words sit in the queue panel as a row of this device ("On this device · waiting
    // for connection"); once it has them, the chat draws the message with its receipt.
    if (row.matches('li[data-queue-row]'))
      return (
        row.querySelector('[data-queue-meta="status"]')?.textContent ??
        row.getAttribute('data-queue-state') ??
        ''
      ).trim();
    const parts: string[] = [];
    const chip = row.querySelector('.fy-receipt-chip');
    if (chip !== null) parts.push((chip.textContent ?? '').trim());
    const receipt = row.querySelector('[data-send-receipt]');
    if (receipt !== null) parts.push((receipt.getAttribute('aria-label') ?? '').split(',')[0]?.trim() ?? '');
    const note = row.querySelector('.fy-receipt-note');
    if (note !== null) parts.push((note.textContent ?? '').trim());
    return parts.filter(part => part !== '').join(' · ');
  };
  const tick = (): void => {
    if (state.done) return;
    const now = performance.now();
    const epoch = Date.now();
    for (const token of state.watch)
      if (state.seen[token] === undefined && find(token, false) !== null) state.seen[token] = epoch;
    if (state.sendToken === null || state.tapAt === undefined) return;
    const element = find(state.sendToken, true);
    const at = now - state.tapAt;
    state.frames.push({ at, shown: element !== null });
    if (element !== null) {
      state.shownAt ??= at;
      const row = rowOf(element);
      const label = labelOf(row);
      const last = state.labels[state.labels.length - 1];
      if (label !== '' && last?.label !== label) state.labels.push({ at, label });
      if (state.settledAt === undefined && row.querySelector('[data-send-fate]') !== null) state.settledAt = at;
      if (state.deliveredAt === undefined && row.querySelector('[data-send-fate="delivered"]') !== null)
        state.deliveredAt = at;
    }
    const box = field();
    if (state.boxEmptyAt === undefined && box !== null && emptyField(box)) state.boxEmptyAt = at;
    if (
      at > capMs ||
      (state.settledAt !== undefined &&
        state.boxEmptyAt !== undefined &&
        at > state.settledAt + 300 &&
        (!waitDelivered || state.deliveredAt !== undefined))
    ) {
      state.done = true;
      state.endAt = at;
    }
  };
  document.addEventListener(
    'click',
    event => {
      const target = event.target as Element | null;
      if (target?.closest('[data-composer-send]') != null && state.tapAt === undefined) {
        state.tapAt = performance.now();
        // The tap itself: what is on screen and in the box at this instant is the "before".
        tick();
      }
    },
    true,
  );
  new MutationObserver(tick).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  const frame = (): void => {
    tick();
    if (!state.done) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // A page that is hidden or throttled still ends: the watch has a clock of its own.
  setInterval(tick, 250);
  w.__fyRig = {
    watch: (token: string) => {
      state.watch.push(token);
      tick();
    },
    seen: (token: string) => state.seen[token],
    done: () => state.done,
    report: () => ({
      tapped: state.tapAt !== undefined,
      shownAt: state.shownAt,
      boxEmptyAt: state.boxEmptyAt,
      settledAt: state.settledAt,
      deliveredAt: state.deliveredAt,
      labels: state.labels,
      frames: state.frames,
      endAt: state.endAt,
    }),
  };
};

/** Installs the probe into a page. */
export const watchPage = (page: Page, sendToken: string | null, capMs: number, waitDelivered = false): Promise<void> =>
  page.evaluate(installProbe, { sendToken, capMs, waitDelivered }) as Promise<void>;
