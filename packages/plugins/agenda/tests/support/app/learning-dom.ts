/** DOM helpers the Learning suites share: find by visible text, click, wait. */

import { interact, settleUntil } from '@ferretry/app/testing';

export const textOf = (root: ParentNode): string => (root as HTMLElement).textContent ?? '';

export const click = async (element: Element): Promise<void> => {
  await interact(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

/** Waits until the root's text includes `text`. */
export const waitForText = async (root: ParentNode, text: string): Promise<void> => {
  await settleUntil(() => textOf(root).includes(text), `"${text}" on screen`, interact);
};

/** Waits until `ready` holds. */
export const waitFor = async (ready: () => boolean, what: string): Promise<void> => {
  await settleUntil(ready, what, interact);
};
