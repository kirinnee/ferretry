/** The shell's DOM harness (`@ferretry/app/testing`) with a document registered, plus the few gestures these tests use. */
import { onTestFinished } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, mount, must } from '@ferretry/app/testing';

ensureDom();

export { interact, mount };

export const click = async (element: Element | null): Promise<void> => {
  const target = must(element, 'a clickable') as HTMLElement;
  await interact(() => target.click());
};

let clock: ManualClock | undefined;

/**
 * Puts the page's timers on a clock the test moves by hand (until the test ends): from then on `settle(ms)` moves it by
 * `ms` instead of waiting, so a poll delay of 100 ms costs no time at all.
 */
export const useManualClock = (): void => {
  if (clock !== undefined) return;
  const installed = installManualClock();
  clock = installed;
  // Registered against the CALLING test: this module is loaded once, so a module-level hook would belong to the first file only.
  onTestFinished(() => {
    installed.restore();
    if (clock === installed) clock = undefined;
  });
};

/** Lets a settled promise chain (a fake client's answer, then state updates) run inside `act`; on the manual clock, moves it by `ms`. */
export const settle = async (ms = 0): Promise<void> => {
  await interact(async () => {
    if (clock !== undefined) {
      clock.advance(ms);
      await new Promise(resolve => setImmediate(resolve));
    } else await new Promise(resolve => setTimeout(resolve, ms));
  });
};

export const q = <T extends Element>(root: ParentNode, selector: string): T =>
  must(root.querySelector<T>(selector), selector);

export const buttonNamed = (root: ParentNode, text: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(
      each => each.textContent?.trim() === text || each.getAttribute('aria-label') === text,
    ),
    `button ${text}`,
  );

/** Settles in small steps until `done()` holds: each timer-driven state change needs its own `act` to flush. */
export const settleUntil = async (done: () => boolean, steps = 60): Promise<void> => {
  for (let step = 0; step < steps && !done(); step += 1) await settle(8);
};

/** Types into a controlled React input the way a keyboard does: through the native setter, then `input`. */
export const typeInto = async (element: Element | null, value: string): Promise<void> => {
  const input = must(element, 'an input') as HTMLInputElement;
  await interact(() => {
    const setter = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'a value setter');
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
