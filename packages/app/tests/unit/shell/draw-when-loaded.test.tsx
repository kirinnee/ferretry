/**
 * A view is drawn in the moment its code arrives. React alone holds a finished wait back until 300 ms after the loader was shown, so these
 * rows run outside `act` (which flushes that hold) and judge the ORDER of what happens: the view stands before a timer that starts when the
 * code arrives and ends well before React would let go. A slow computer makes both late and changes nothing in their order.
 */
import { afterEach, expect, test } from 'bun:test';
import { type ReactNode, Suspense, use } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useDrawWhenLoaded } from '../../../src/shell/draw-when-loaded.ts';
import { registerDom } from '../../support/dom.ts';

registerDom();

const world = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const inAct = world.IS_REACT_ACT_ENVIRONMENT;
let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
  world.IS_REACT_ACT_ENVIRONMENT = inAct;
});

const HOLD_BY_REACT_MS = 300;
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

/** A lazy view as `app/lazy.ts` makes one, whose code arrives when the row says so. */
const lazyView = () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  let there = false;
  const View = (): ReactNode => use(promise);
  return {
    View: Object.assign(View, { loading: () => (there ? undefined : promise) }),
    arrive: () => {
      there = true;
      resolve('the page');
    },
  };
};

const draw = (Page: () => ReactNode): HTMLElement => {
  world.IS_REACT_ACT_ENVIRONMENT = false;
  const container = document.createElement('div');
  root = createRoot(container);
  root.render(<Page />);
  return container;
};

const shows = async (container: HTMLElement, words: string): Promise<void> => {
  while (container.textContent !== words) await sleep(1);
};

test('the view stands before the 300 ms are over that React holds a finished wait back', async () => {
  // Arrange
  const { View, arrive } = lazyView();
  const container = draw(() => {
    useDrawWhenLoaded([View]);
    return (
      <Suspense fallback="loading">
        <View />
      </Suspense>
    );
  });
  await shows(container, 'loading');

  // Act
  arrive();
  const first = await Promise.race([
    shows(container, 'the page').then(() => 'the view'),
    sleep(HOLD_BY_REACT_MS / 2).then(() => 'the timer'),
  ]);

  // Assert
  expect(first).toBe('the view');
});

test('a view whose code comes late stands under its loader until it is there', async () => {
  // Arrange
  const { View, arrive } = lazyView();
  const container = draw(() => {
    useDrawWhenLoaded([View]);
    return (
      <Suspense fallback="loading">
        <View />
      </Suspense>
    );
  });
  await shows(container, 'loading');

  // Act
  await sleep(HOLD_BY_REACT_MS * 1.5);
  const beforeItCame = container.textContent;
  arrive();
  await shows(container, 'the page');

  // Assert
  expect(beforeItCame).toBe('loading');
});

test('views that are no lazy ones, or not there, are nothing to wait for', async () => {
  // Arrange
  let draws = 0;

  // Act
  const container = draw(() => {
    draws += 1;
    useDrawWhenLoaded([undefined, () => null]);
    return 'the page';
  });
  await shows(container, 'the page');
  await sleep(20);

  // Assert
  expect(draws).toBe(1);
});
