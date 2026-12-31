/**
 * A view is drawn in the moment its code arrives. React alone holds a finished wait back until 300 ms after the loader was shown, so this row
 * runs on the real clock, outside `act` (which flushes that hold): the load takes 20 ms and the view stands well before 300.
 */
import { afterEach, expect, test } from 'bun:test';
import { type ReactNode, Suspense, use } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useDrawWhenLoaded } from '../../../src/shell/draw-when-loaded.ts';
import { ensureDom } from '../../support/dom.ts';

ensureDom();

const world = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const inAct = world.IS_REACT_ACT_ENVIRONMENT;
let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
  world.IS_REACT_ACT_ENVIRONMENT = inAct;
});

const LOAD_MS = 20;

/** A lazy view as `app/lazy.ts` makes one. */
const lazyView = (failure?: Error) => {
  let load: (Promise<string> & { status?: string }) | undefined;
  let there = false;
  const start = (): Promise<string> => {
    load ??= new Promise<string>((give, fail) => {
      setTimeout(() => {
        there = true;
        if (failure === undefined) give('the page');
        else fail(failure);
      }, LOAD_MS);
    });
    return load;
  };
  const View = (): ReactNode => use(start());
  return Object.assign(View, { loading: () => (there ? undefined : start()) });
};

const drawnAfter = async (Page: () => ReactNode): Promise<number> => {
  world.IS_REACT_ACT_ENVIRONMENT = false;
  const container = document.createElement('div');
  root = createRoot(container);
  const began = performance.now();
  root.render(<Page />);
  while (!container.textContent?.includes('the page')) {
    if (performance.now() - began > 2_000) throw new Error('never drawn');
    await new Promise(done => setTimeout(done, 5));
  }
  return performance.now() - began;
};

test('the view stands as soon as it is loaded, not 300 ms after its loader', async () => {
  const View = lazyView();
  const took = await drawnAfter(() => {
    useDrawWhenLoaded([View]);
    return (
      <Suspense fallback="loading">
        <View />
      </Suspense>
    );
  });
  expect(took).toBeLessThan(250);
});

test('views that are no lazy ones, or not there, are nothing to wait for', async () => {
  const took = await drawnAfter(() => {
    useDrawWhenLoaded([undefined, () => null]);
    return 'the page';
  });
  expect(took).toBeLessThan(250);
});
