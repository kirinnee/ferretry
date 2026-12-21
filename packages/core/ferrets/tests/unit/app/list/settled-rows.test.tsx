/**
 * The hold under a hand: a press ends however it ends, and a release nobody heard still ends by itself.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AFTER_POINTER_MS, POINTER_DOWN_MAX_MS, useListFreeze } from '../../../../app/features/list/settled-rows.ts';
import type { Timers } from '../../../../app/features/list/use-timed.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';

class Clock implements Timers {
  now = 0;
  readonly #due: { at: number; run: () => void; live: boolean }[] = [];
  after(ms: number, run: () => void): () => void {
    const item = { at: this.now + ms, run, live: true };
    this.#due.push(item);
    return () => {
      item.live = false;
    };
  }
  advance(ms: number): void {
    this.now += ms;
    for (const item of this.#due.splice(0))
      if (!item.live) continue;
      else if (item.at <= this.now) item.run();
      else this.#due.push(item);
  }
}

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

function Probe({ timers }: { readonly timers: Timers }) {
  const freeze = useListFreeze(timers);
  return (
    <div data-frozen={String(freeze.frozen)} data-list="" {...freeze.handlers}>
      list
    </div>
  );
}

const frozen = (): string | null =>
  mounted?.container.querySelector('[data-list]')?.getAttribute('data-frozen') ?? null;
const fire = (target: EventTarget, type: string): void => void target.dispatchEvent(new Event(type, { bubbles: true }));

describe('a press on the list', () => {
  it('holds the rows while it is down, and for a moment after the pointer lifts on the list', async () => {
    const clock = new Clock();
    mounted = await mount(<Probe timers={clock} />);
    const list = mounted.container.querySelector('[data-list]') as Element;
    await interact(() => fire(list, 'pointerdown'));
    expect(frozen()).toBe('true');
    await interact(() => fire(list, 'pointerup'));
    expect(frozen()).toBe('true');
    await interact(() => clock.advance(AFTER_POINTER_MS));
    expect(frozen()).toBe('false');
  });

  it('ends on a release or cancel anywhere in the window, and on the page losing focus', async () => {
    for (const [target, type] of [
      [document.body, 'pointerup'],
      [document.body, 'pointercancel'],
      [window, 'blur'],
    ] as const) {
      const clock = new Clock();
      mounted = await mount(<Probe timers={clock} />);
      const list = mounted.container.querySelector('[data-list]') as Element;
      await interact(() => fire(list, 'pointerdown'));
      await interact(() => fire(target, type));
      await interact(() => clock.advance(AFTER_POINTER_MS));
      expect(frozen()).toBe('false');
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it('a release nobody heard ends by itself after the longest a press is believed', async () => {
    const clock = new Clock();
    mounted = await mount(<Probe timers={clock} />);
    const list = mounted.container.querySelector('[data-list]') as Element;
    await interact(() => fire(list, 'pointerdown'));
    await interact(() => clock.advance(POINTER_DOWN_MAX_MS - 1));
    expect(frozen()).toBe('true');
    await interact(() => clock.advance(1));
    await interact(() => clock.advance(AFTER_POINTER_MS));
    expect(frozen()).toBe('false');
  });
});
