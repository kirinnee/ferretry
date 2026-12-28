import { showTaskHere } from '@ferretry/app';
import { taskOfPath } from './paths.ts';

/**
 * A TASK's address is first offered to the chat on screen, which opens the task as a tab of its side column and leaves the page where it is.
 * False for any other address, and where no chat stands beside the press (a phone, the Board, a topic's own page): it is a page then.
 */
export const openedBeside = (to: string): boolean => {
  const asked = taskOfPath(to);
  return asked !== undefined && showTaskHere(asked);
};

/** In-app navigation without owning the router: push the address and tell the shell's router the location moved. */
export const navigateTo = (to: string): void => {
  if (openedBeside(to)) return;
  const browser = globalThis as unknown as {
    readonly history?: { pushState(state: unknown, title: string, url: string): void };
    readonly dispatchEvent?: (event: unknown) => boolean;
    readonly PopStateEvent?: new (type: string) => unknown;
  };
  browser.history?.pushState(null, '', to);
  if (browser.PopStateEvent !== undefined) browser.dispatchEvent?.(new browser.PopStateEvent('popstate'));
};
