/**
 * A view is drawn in the moment its code arrives. React alone holds a finished wait back until 300 ms after the loader was shown, so these
 * rows run outside `act` (which flushes that hold) and judge the ORDER of what happens: the view stands within a few turns of the event loop
 * after its code, with no timer of React's between the two (the unit tier's guard names such a wait).
 */
import { afterEach, expect, test } from 'bun:test';
import { lazy, type ReactNode, Suspense } from 'react';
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

/** Every step React needs for a draw is a turn or two; its hold is some hundred. */
const A_FEW_TURNS = 40;
const aFewTurns = async (): Promise<void> => {
  for (let turn = 0; turn < A_FEW_TURNS; turn += 1) await new Promise(done => setTimeout(done, 0));
};

const draw = async (Page: () => ReactNode): Promise<HTMLElement> => {
  world.IS_REACT_ACT_ENVIRONMENT = false;
  const container = document.createElement('div');
  root = createRoot(container);
  root.render(<Page />);
  await aFewTurns();
  return container;
};

/** A page with one lazy view under a loader; its code arrives when the row says so. The view says what it waits for, as a plugin's does. */
const pageOf = () => {
  const code = Promise.withResolvers<() => ReactNode>();
  let there = false;
  const Arriving = lazy(async () => {
    const view = await code.promise;
    there = true;
    return { default: view };
  });
  const View = Object.assign(() => <Arriving />, { loading: () => (there ? undefined : code.promise) });
  const Page = (): ReactNode => {
    useDrawWhenLoaded([View]);
    return (
      <Suspense fallback="loading">
        <View />
      </Suspense>
    );
  };
  return { Page, code };
};

test('the view stands as soon as its code is there, before the time React holds a finished wait back', async () => {
  // Arrange
  const { Page, code } = pageOf();
  const container = await draw(Page);

  // Act
  code.resolve(() => 'the page');
  await aFewTurns();

  // Assert
  expect(container.textContent).toBe('the page');
});

test('a view whose code comes late stands under its loader until it is there', async () => {
  // Arrange
  const { Page } = pageOf();

  // Act
  const container = await draw(Page);

  // Assert
  expect(container.textContent).toBe('loading');
});

test('views that are no lazy ones, or not there, are nothing to wait for', async () => {
  // Arrange
  let draws = 0;

  // Act
  const container = await draw(() => {
    draws += 1;
    useDrawWhenLoaded([undefined, () => null]);
    return 'the page';
  });

  // Assert
  expect([container.textContent, draws]).toEqual(['the page', 1]);
});
