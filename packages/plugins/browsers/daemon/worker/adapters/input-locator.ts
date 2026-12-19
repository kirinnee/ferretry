import type { ElementHandle, Locator } from 'playwright-core';
import { type InputHandle, type InputLocator, playwrightNodeOf } from '../../target/lib/fields.ts';

function inputHandleOf(handle: ElementHandle): InputHandle {
  return {
    ownerFrame: async () => await handle.ownerFrame(),
    describe: async () => await playwrightNodeOf(handle),
    boundingBox: async () => await handle.boundingBox(),
    isVisible: async () => await handle.isVisible(),
    dispose: async () => await handle.dispose(),
  };
}

export function inputLocatorOf(locator: Locator): InputLocator {
  return {
    first: () => inputLocatorOf(locator.first()),
    nth: index => inputLocatorOf(locator.nth(index)),
    count: async () => await locator.count(),
    // What a read of the page could show: its text and its accessibility tree, read by Playwright in its own world (readInputText).
    innerText: async options => await locator.innerText(options),
    ariaSnapshot: async options => await locator.ariaSnapshot(options),
    elementHandle: async options => {
      const handle = await locator.elementHandle(options);
      return handle === null ? null : inputHandleOf(handle);
    },
  };
}
