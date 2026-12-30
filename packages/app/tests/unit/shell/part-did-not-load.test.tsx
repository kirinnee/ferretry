import { afterEach, describe, expect, test } from 'bun:test';
import { isFileFailure } from '../../../src/shell/part-file.ts';
import { ViewBoundary } from '../../../src/shell/views.tsx';
import { type Mounted, mount } from '../../support/dom.ts';

/**
 * A PART WHOSE FILE COULD NOT BE HAD says so, with the one press that brings the page the computer is on; a real fault of a part keeps
 * the words it has always had. What tells them apart is only the words of the browser's failed import.
 */

function Throws({ error }: { readonly error: Error }): never {
  throw error;
}

const failedImport = (): Error =>
  new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/screens-BVRpxIjB.js');

let view: Mounted | null = null;
const quiet = console.error;
afterEach(async () => {
  await view?.unmount();
  view = null;
  console.error = quiet;
});

const draw = async (
  error: Error,
  props: { readonly fallback?: React.ReactNode; readonly onFailed?: (reason: string) => void } = {},
) => {
  console.error = () => {};
  view = await mount(
    <ViewBoundary title="Projects" {...props}>
      <Throws error={error} />
    </ViewBoundary>,
  );
  return view;
};

describe('a part whose file could not be had', () => {
  test('says it did not load and offers the one press, not the words of a fault', async () => {
    const drawn = await draw(failedImport());
    expect(drawn.container.textContent).toContain('Projects did not load.');
    expect(drawn.container.textContent).not.toContain('stopped working');
    const buttons = [...drawn.container.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual(['Reload to open this']);
  });

  test('a real fault of the part keeps its words and offers no press', async () => {
    const drawn = await draw(new Error('boom'));
    expect(drawn.container.textContent).toContain('Projects stopped working on this screen.');
    expect(drawn.container.querySelectorAll('button')).toHaveLength(0);
  });

  test('a fault that only happens to be a TypeError is still a fault', async () => {
    const drawn = await draw(new TypeError("Cannot read properties of undefined (reading 'SessionChatPage')"));
    expect(drawn.container.textContent).toContain('Projects stopped working on this screen.');
  });

  test('a host that put its own fallback there keeps it, and is told which kind it was', async () => {
    const told: string[] = [];
    const drawn = await draw(failedImport(), { fallback: <p>host line</p>, onFailed: reason => told.push(reason) });
    expect(drawn.container.textContent).toBe('host line');
    expect(told).toEqual(['Projects did not load']);
    const fault = await draw(new Error('boom'), { fallback: <p>host line</p>, onFailed: reason => told.push(reason) });
    expect(fault.container.textContent).toBe('host line');
    expect(told).toEqual(['Projects did not load', 'Projects stopped working']);
  });
});

describe('the words of a failed import, in each browser', () => {
  test.each([
    ['Chrome', 'Failed to fetch dynamically imported module: https://app.example/assets/a.js'],
    ['Firefox', 'error loading dynamically imported module: https://app.example/assets/a.js'],
    ['Safari', 'Importing a module script failed.'],
    ['the build helper', 'Unable to preload CSS for /assets/a.css'],
  ])('%s', (_browser, message) => {
    expect(isFileFailure(new TypeError(message))).toBe(true);
  });

  test.each([
    ['a network request of the part', new TypeError('Failed to fetch')],
    ['a plain fault', new Error('boom')],
    ['a read of nothing', new TypeError("Cannot read properties of undefined (reading 'x')")],
    ['not an error at all', 'Failed to fetch dynamically imported module'],
  ])('%s is not one', (_what, error) => {
    expect(isFileFailure(error)).toBe(false);
  });
});
