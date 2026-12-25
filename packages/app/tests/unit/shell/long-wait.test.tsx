import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { use } from 'react';
import { LONG_WAIT_MS, LongWait, longWaitFacts } from '../../../src/shell/long-wait.tsx';
import { ViewBoundary } from '../../../src/shell/views.tsx';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';

/** A view whose code never comes must not leave the person at an endless loader. */
let clock: ManualClock;
let view: Mounted | null = null;
let warned: ReturnType<typeof spyOn<Console, 'warn'>>;
beforeEach(() => {
  clock = installManualClock();
  warned = spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  warned.mockRestore();
  clock.restore();
});
const pass = (ms: number): Promise<void> => interact(async () => clock.advance(ms));
const long = (): HTMLElement | null => view?.container.querySelector<HTMLElement>('[data-long-wait]') ?? null;

const waitingView = () => {
  const code = Promise.withResolvers<string>();
  const View = () => <p data-view="">{use(code.promise)}</p>;
  return { View, come: code.resolve };
};

describe('a page whose code does not come', () => {
  it('says so once the wait is long, offers a way on, and records what it knows', async () => {
    const { View } = waitingView();
    view = await mount(
      <ViewBoundary page title="Conversation">
        <View />
      </ViewBoundary>,
    );
    await pass(LONG_WAIT_MS - 1);
    expect(long()).toBeNull();
    expect(warned).not.toHaveBeenCalled();
    await pass(1);
    expect(long()?.textContent).toBe('This is taking longer than usual.Try again');
    // The loader and its words stay: the view is still being waited for.
    expect(view.container.querySelector('[data-loading="page"]')?.textContent).toContain('Loading Conversation…');
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]?.[0]).toContain('"waitingFor":"Loading Conversation…"');
    expect(warned.mock.calls[0]?.[0]).toContain('"stylesheetsMissing":[]');
  });

  it('gives its place to the view when the code comes after all', async () => {
    const { View, come } = waitingView();
    view = await mount(
      <ViewBoundary page title="Conversation">
        <View />
      </ViewBoundary>,
    );
    await pass(LONG_WAIT_MS);
    expect(long()).not.toBeNull();
    await interact(async () => come('the chat'));
    expect(view.container.querySelector('[data-view]')?.textContent).toBe('the chat');
    expect(long()).toBeNull();
  });

  it('says nothing for a view that came in time', async () => {
    const { View, come } = waitingView();
    view = await mount(
      <ViewBoundary page title="Conversation">
        <View />
      </ViewBoundary>,
    );
    await pass(LONG_WAIT_MS - 1);
    await interact(async () => come('the chat'));
    await pass(LONG_WAIT_MS);
    expect(long()).toBeNull();
    expect(warned).not.toHaveBeenCalled();
  });

  it('adds nothing to a panel, which waits on the shell’s one bar', async () => {
    const { View } = waitingView();
    view = await mount(
      <ViewBoundary title="Conversation">
        <View />
      </ViewBoundary>,
    );
    await pass(LONG_WAIT_MS * 2);
    expect(long()).toBeNull();
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('Try again', () => {
  it('opens the page anew, once per press', async () => {
    let reloads = 0;
    view = await mount(<LongWait afterMs={10} label="Loading Conversation…" reload={() => (reloads += 1)} />);
    await pass(10);
    expect(reloads).toBe(0);
    await interact(() => view?.container.querySelector('button')?.click());
    expect(reloads).toBe(1);
  });
});

describe('what is recorded', () => {
  it('names the stylesheets that are not here by file name only', () => {
    const page = {
      visibilityState: 'visible',
      querySelectorAll: () => [
        { sheet: {}, getAttribute: () => '/assets/here-1.css' },
        { sheet: null, getAttribute: () => 'https://app.example/assets/missing-2.css?v=1' },
        { sheet: null, getAttribute: () => null },
      ],
    } as unknown as Document;
    const device = { onLine: false, serviceWorker: { controller: {} } } as unknown as Navigator;
    expect(longWaitFacts('Loading Conversation…', page, device)).toEqual({
      waitingFor: 'Loading Conversation…',
      online: false,
      visible: true,
      installed: true,
      stylesheetsMissing: ['missing-2.css', ''],
    });
  });

  it('answers where a browser has no service worker', () => {
    const page = { visibilityState: 'hidden', querySelectorAll: () => [] } as unknown as Document;
    expect(longWaitFacts('x', page, { onLine: true } as unknown as Navigator)).toMatchObject({
      installed: false,
      visible: false,
    });
  });
});
