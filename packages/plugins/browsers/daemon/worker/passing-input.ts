/**
 * THE INPUT THAT ONLY PASSES OVER A PAGE: a wheel, and a move with no button down.
 *
 * Every other input is a write: it ends the clean interval of the picture guard, and no picture is taken while it is on its way. A person who
 * scrolls sends one for every frame their screen draws and Chrome answers each with its next frame, so with these counted as writes there was
 * always one on its way and the page stood still on the screen until the finger did (measured: no picture at all in 6 seconds).
 *
 * They put nothing into a page. What a page does on them it can do by itself at any time, and that is watched where it shows: an element that
 * comes, or that becomes a secret field, ends the clean interval whoever caused it. A page that holds a secret field, or that could
 * not be looked at first, is not passed over: there they are writes as before.
 */
import type { BrowserInputEvent } from '../../contract/wire/browser.ts';

export const passesOver = (event: BrowserInputEvent): boolean =>
  event.kind === 'mouse' &&
  (event.type === 'mouseWheel' || (event.type === 'mouseMoved' && (event.buttons ?? 0) === 0));

/** This long without one ends a run: the next one begins another. */
export const PASSING_RUN_MS = 250;

/**
 * Whether one of these begins a run on its page. Only the first of a run tells the page's cast of an input (so a change it makes is never taken
 * for the redraw of a screenshot): told of each, the cast would give up every picture it is about to send.
 */
export class PassingRuns {
  private readonly last = new Map<string, number>();

  begins(page: string, now: number): boolean {
    const before = this.last.get(page);
    this.last.set(page, now);
    return before === undefined || now - before > PASSING_RUN_MS;
  }

  forget(page: string): void {
    this.last.delete(page);
  }
}
