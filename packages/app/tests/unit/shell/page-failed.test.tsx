import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { use, useEffect } from 'react';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { isFailedLoad, watchFailedLoads } from '../../../src/shell/failed-loads.ts';
import { TryAgain } from '../../../src/shell/try-again.tsx';
import { PluginView, ViewBoundary } from '../../../src/shell/views.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';

/** A page whose file failed, or that broke, says which it was and offers a way on (the browser remembers a failed import). */
let view: Mounted | null = null;
let quiet: ReturnType<typeof spyOn<Console, 'error'>>;
beforeEach(() => {
  quiet = spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  quiet.mockRestore();
});

/** What the build's import helper does with a file that fails: it tells the page, then rejects with the same error. */
const told = (target: EventTarget, error: unknown): void => {
  target.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
};
const failing = (error: Error) => {
  const code = Promise.reject(error);
  code.catch(() => undefined);
  return () => <p>{use(code)}</p>;
};
const Breaks = (): never => {
  throw new TypeError('no such field');
};

describe('a page that cannot be drawn', () => {
  it('says that it could not be loaded when it was the file, whatever the browser calls the error', async () => {
    const page = new EventTarget();
    watchFailedLoads(page);
    const error = new TypeError('Importing a module script failed.');
    told(page, error);
    const View = failing(error);
    view = await mount(
      <ViewBoundary page title="Conversation">
        <View />
      </ViewBoundary>,
    );
    expect(view.container.querySelector('[role="alert"][data-page-failed="file"]')?.textContent).toBe(
      'This page could not be loaded.Try again',
    );
  });

  it('keeps its old sentence, with the same way on, when the page itself broke', async () => {
    view = await mount(
      <ViewBoundary page title="Conversation">
        <Breaks />
      </ViewBoundary>,
    );
    expect(view.container.querySelector('[data-page-failed="view"]')?.textContent).toBe(
      'Conversation stopped working on this screen.Try again',
    );
  });

  it('leaves a panel its one line, and a view with a stand-in its stand-in', async () => {
    view = await mount(
      <>
        <ViewBoundary title="Queue">
          <Breaks />
        </ViewBoundary>
        <ViewBoundary fallback={<i>instead</i>} page title="Renderer">
          <Breaks />
        </ViewBoundary>
      </>,
    );
    expect(view.container.textContent).toBe('Queue stopped working on this screen.instead');
    expect(view.container.querySelector('button')).toBeNull();
  });
});

describe('the next page', () => {
  let mounts = 0;
  const Works = () => {
    useEffect(() => {
      mounts += 1;
    }, []);
    return <p>here it is</p>;
  };
  const runtime = {
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: () => 'Conversation',
    blockedLine: () => undefined,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => ({
      kind: 'ready',
      screens: { breaks: Breaks, 'breaks-too': Breaks, works: Works, 'works-too': Works },
    }),
  };
  const at = (id: string) => (
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <PluginView daemon="d1" plugin="conversation" section="screens" id={id} props={{}} />
    </ShellContext.Provider>
  );
  const said = () => view?.container.textContent;

  it('is drawn: the failure of the page before it is not its own', async () => {
    view = await mount(at('breaks'));
    expect(said()).toContain('stopped working');
    await view.render(at('works'));
    expect(said()).toBe('here it is');
    await view.render(at('breaks'));
    expect(said()).toContain('stopped working');
    await view.render(at('breaks-too'));
    expect(said()).toContain('stopped working');
  });

  it('is not built anew when both are one healthy view', async () => {
    mounts = 0;
    view = await mount(at('works'));
    await view.render(at('works-too'));
    expect(mounts).toBe(1);
  });
});

describe('Try again', () => {
  it('opens the page anew, once per press', async () => {
    let reloads = 0;
    view = await mount(<TryAgain reload={() => (reloads += 1)} />);
    await interact(() => view?.container.querySelector('button')?.click());
    expect(reloads).toBe(1);
  });
});

describe('which errors are a failed file', () => {
  it('knows the very error it was told of, never one that only reads the same', () => {
    const page = new EventTarget();
    watchFailedLoads(page);
    const error = new Error('Failed to fetch dynamically imported module');
    told(page, error);
    expect(isFailedLoad(error)).toBe(true);
    expect(isFailedLoad(new Error(error.message))).toBe(false);
  });

  it('takes an event with nothing in it, and never cancels one', () => {
    const page = new EventTarget();
    watchFailedLoads(page);
    told(page, undefined);
    const event = new Event('vite:preloadError', { cancelable: true });
    page.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(isFailedLoad(undefined)).toBe(false);
    expect(isFailedLoad('text')).toBe(false);
  });
});
