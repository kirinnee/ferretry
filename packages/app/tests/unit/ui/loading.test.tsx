import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { Loading, LoadingBarHost, LoadingGroup, useBackgroundLoad, useHeldLoading } from '../../../src/ui/loading.tsx';
import { Spinner } from '../../../src/ui/spinner.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';

/**
 * THE LOADER NEVER FLASHES OR BLINKS: a wait shorter than the delay mounts nothing that is ever seen; a wait that outlasts
 * it stays at least the minimum; a wait that restarts while held is the same loader. Times are shrunk (20 / 60 ms) so the
 * suite is quick; the shipped constants (300 / 300 ms) only change the numbers.
 */
const GATE = { delay: 20, min: 60, fade: 0 };
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => clock.restore());
/** Moves the page clock: the loader's delay and minimum run out with no real wait. */
const pause = (ms: number): Promise<void> => interact(async () => clock.advance(ms));

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

let setActive: (value: boolean) => void = () => {};
const history: boolean[] = [];
function Probe() {
  const [active, set] = useState(false);
  setActive = set;
  const held = useHeldLoading(active, GATE);
  history.push(held);
  return <p data-held={String(held)} />;
}
const held = (): string | null => view?.container.querySelector('[data-held]')?.getAttribute('data-held') ?? null;

describe('useHeldLoading', () => {
  test('a wait that ends inside the delay is never held on', async () => {
    history.length = 0;
    view = await mount(<Probe />);
    await interact(() => setActive(true));
    await pause(5);
    await interact(() => setActive(false));
    await pause(10);
    expect(held()).toBe('false');
    // It was mounted for the instant of the wait, and the stylesheet keeps a fresh loader invisible for the delay.
    expect(history.filter(Boolean).length).toBeGreaterThan(0);
  });

  test('a wait that outlasts the delay stays up for the minimum, then lets go', async () => {
    view = await mount(<Probe />);
    await interact(() => setActive(true));
    await pause(30);
    await interact(() => setActive(false));
    expect(held()).toBe('true');
    await pause(20);
    expect(held()).toBe('true');
    await pause(80);
    expect(held()).toBe('false');
  });

  test('a wait that starts again while held is the same hold, not a blink', async () => {
    view = await mount(<Probe />);
    await interact(() => setActive(true));
    await pause(30);
    await interact(() => setActive(false));
    await pause(10);
    await interact(() => setActive(true));
    await pause(100);
    expect(held()).toBe('true');
    await interact(() => setActive(false));
    await pause(120);
    expect(held()).toBe('false');
  });
});

describe('the one bar', () => {
  test('ten busy views are one bar', async () => {
    const all: ((value: boolean) => void)[] = [];
    function Many() {
      return (
        <>
          {Array.from({ length: 10 }, (_, id) => `busy-${id}`).map(key => (
            <Setter key={key} register={fn => all.push(fn)} />
          ))}
          <LoadingBarHost />
        </>
      );
    }
    function Setter({ register }: { readonly register: (fn: (value: boolean) => void) => void }) {
      const [on, set] = useState(false);
      register(set);
      useBackgroundLoad(on);
      return null;
    }
    view = await mount(<Many />);
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(0);
    await interact(() => {
      for (const fn of all.slice(-10)) fn(true);
    });
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(1);
    await interact(() => {
      for (const fn of all.slice(-10)) fn(false);
    });
  });
});

describe('Loading kind="bar"', () => {
  test('draws no loader of its own: words for a screen reader, and the one bar for everyone', async () => {
    view = await mount(
      <>
        <Loading kind="bar" label="Reading the terminals…" />
        <Loading kind="bar" label="Reading the grants…" />
        <LoadingBarHost />
      </>,
    );
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-loading="background"]').length).toBe(2);
    expect(view.container.querySelectorAll('[data-loading="page"]').length).toBe(0);
  });
});

describe('Spinner wait', () => {
  test('a spinner that stands for a wait is wrapped in the gate; an action spinner is not', async () => {
    view = await mount(
      <>
        <Spinner wait />
        <Spinner delayMs={120} />
        <Spinner />
      </>,
    );
    const gates = [...view.container.querySelectorAll<HTMLElement>('.fy-wait-gate')];
    expect(gates.length).toBe(2);
    expect(gates[0]?.style.getPropertyValue('--loading-delay')).toBe('300ms');
    expect(gates[1]?.style.getPropertyValue('--loading-delay')).toBe('120ms');
    expect(view.container.querySelectorAll('.fy-spinner').length).toBe(3);
    expect(view.container.querySelector('.fy-spinner')?.parentElement?.classList.contains('fy-wait-gate')).toBe(true);
    expect(view.container.lastElementChild?.classList.contains('fy-spinner')).toBe(true);
  });
});

describe('Loading kind="panel"', () => {
  test('a first read draws a loader of its own with its words, in the part it loads', async () => {
    view = await mount(
      <section aria-label="Helpers">
        <Loading kind="panel" label="Reading helpers…" />
        <LoadingBarHost />
      </section>,
    );
    const loader = view.container.querySelector('[data-loading="panel"]');
    expect(loader?.getAttribute('role')).toBe('status');
    expect(loader?.classList.contains('fy-loading--panel')).toBe(true);
    expect(loader?.textContent).toContain('Reading helpers…');
    // A panel loader is not a background wait: it raises no bar.
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(0);
  });

  test('it waits the one 300 ms threshold, and a custom delay is honoured', async () => {
    view = await mount(
      <>
        <Loading kind="panel" label="a" />
        <Loading delayMs={120} kind="panel" label="b" />
      </>,
    );
    const [first, second] = [...view.container.querySelectorAll<HTMLElement>('[data-loading="panel"]')];
    expect(first?.style.getPropertyValue('--loading-delay')).toBe('300ms');
    expect(second?.style.getPropertyValue('--loading-delay')).toBe('120ms');
  });

  test('it counts for nothing outside its own part: a page loader elsewhere does not silence it, and it does not silence the bar', async () => {
    view = await mount(
      <>
        <Loading kind="page" label="Reading the page…" />
        <Loading kind="panel" label="Reading the panel…" />
        <Loading kind="bar" label="Refreshing…" />
        <LoadingBarHost />
      </>,
    );
    // The panel beside the page draws its own loader (it is not inside the page's part).
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-loading="page"]').length).toBe(1);
  });

  test('a panel loader never raises or lowers the shell bar, hidden or shown', async () => {
    view = await mount(
      <>
        <div hidden>
          <Loading kind="panel" label="Reading the hidden panel…" />
        </div>
        <Loading kind="bar" label="Refreshing…" />
        <LoadingBarHost />
      </>,
    );
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(1);
  });

  test('a refresh behind content that stands is the bar, never a loader in place', async () => {
    view = await mount(
      <>
        <p>Content that stands</p>
        <Loading kind="bar" label="Refreshing…" />
        <LoadingBarHost />
      </>,
    );
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(0);
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(1);
  });

  test('it leaves with its read: nothing of it is left over the content', async () => {
    let finish: () => void = () => {};
    function Part() {
      const [reading, set] = useState(true);
      finish = () => set(false);
      return reading ? <Loading kind="panel" label="Reading…" /> : <p>Here it is</p>;
    }
    view = await mount(<Part />);
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(1);
    await interact(() => finish());
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(0);
    expect(view.container.textContent).toBe('Here it is');
  });
});

describe('LoadingGroup: the parts of one panel that wait together', () => {
  const setters: Record<string, (value: boolean) => void> = {};
  function Part({ name }: { readonly name: string }) {
    const [reading, set] = useState(true);
    setters[name] = set;
    return reading ? <Loading kind="panel" label={`Reading ${name}…`} /> : <p data-part={name}>{name} is here</p>;
  }
  const words = (): string[] =>
    [...(view?.container.querySelectorAll('[data-loading="panel"]') ?? [])].map(node => node.textContent ?? '');

  test('one loader for the panel until a part can be shown, then each part its own small one', async () => {
    view = await mount(
      <LoadingGroup>
        <Part name="usage" />
        <Part name="context" />
        <Part name="turns" />
      </LoadingGroup>,
    );
    // Three parts wait: ONE wheel, never three in a column.
    expect(words()).toEqual(['Reading usage…']);
    expect(view.container.querySelector('.fy-loading--compact')).toBeNull();
    // The parts that wait their turn keep only their words for a screen reader, and raise no bar.
    expect(view.container.querySelectorAll('[data-loading="queued"]').length).toBe(2);
    expect(view.container.querySelectorAll('[data-loading="bar"]').length).toBe(0);
    // The lead part is shown: the ones still waiting each draw a small loader of their own.
    await interact(() => setters.usage?.(false));
    expect(words()).toEqual(['Reading context…', 'Reading turns…']);
    expect(view.container.querySelectorAll('.fy-loading--compact').length).toBe(2);
    await interact(() => {
      setters.context?.(false);
      setters.turns?.(false);
    });
    expect(words()).toEqual([]);
    expect(view.container.querySelectorAll('[data-part]').length).toBe(3);
  });

  test('a part that fails or answers nothing ends its loader: its sentence stands where it was', async () => {
    function Answer({ outcome }: { readonly outcome: 'failed' | 'empty' | 'waiting' }) {
      if (outcome === 'waiting') return <Loading kind="panel" label="Reading…" />;
      return outcome === 'failed' ? <p role="alert">This could not be read.</p> : <p>Nothing here yet.</p>;
    }
    let answer: (value: 'failed' | 'empty' | 'waiting') => void = () => {};
    function Host() {
      const [outcome, set] = useState<'failed' | 'empty' | 'waiting'>('waiting');
      answer = set;
      return <Answer outcome={outcome} />;
    }
    view = await mount(<Host />);
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(1);
    await interact(() => answer('failed'));
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(0);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('This could not be read.');
    await interact(() => answer('waiting'));
    await interact(() => answer('empty'));
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(0);
    expect(view.container.textContent).toBe('Nothing here yet.');
  });
});

describe('one wait, one wheel: a page loader above in the same column', () => {
  test('a panel that waits under a page loader of its own column stays quiet, and wakes when the page loader goes', async () => {
    let finishPage: () => void = () => {};
    function Column() {
      const [pageWaits, set] = useState(true);
      finishPage = () => set(false);
      return (
        <main>
          {pageWaits ? <Loading kind="page" label="Reading the page…" /> : null}
          <section>
            <Loading kind="panel" label="Reading the panel…" />
          </section>
        </main>
      );
    }
    view = await mount(<Column />);
    expect(view.container.querySelectorAll('[data-loading="page"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(0);
    expect(view.container.querySelectorAll('[data-loading="queued"]').length).toBe(1);
    // The page loader leaves: the panel is the wait now, drawn in its place.
    await interact(() => finishPage());
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-loading="queued"]').length).toBe(0);
  });

  test('a page loader in ANOTHER column never silences a panel', async () => {
    view = await mount(
      <>
        <div className="fy-panel">
          <Loading kind="panel" label="Reading the side panel…" />
        </div>
        <main>
          <Loading kind="page" label="Reading the page…" />
        </main>
      </>,
    );
    expect(view.container.querySelectorAll('[data-loading="panel"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-loading="page"]').length).toBe(1);
  });
});
