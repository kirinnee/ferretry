/** "What changed" on an item's page, asked for as a person does: "…" on top, then its row. */
import { interact } from '@ferretry/app/testing';
import { click, spin } from './agenda-mount.tsx';

const rows = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];

/** Whether the item's "…" offers it (no "…" at all offers nothing). */
export const offersChanges = async (root: HTMLElement): Promise<boolean> => {
  if (root.querySelector('[data-ask-more]') === null) return false;
  await click(root, '[data-ask-more]');
  const offered = rows().some(each => each.textContent === 'What changed');
  await click(root, '[data-ask-more]');
  return offered;
};

export const openChanges = async (root: HTMLElement): Promise<void> => {
  await click(root, '[data-ask-more]');
  const row = rows().find(each => each.textContent === 'What changed');
  if (row === undefined) throw new Error('"…" does not offer What changed');
  await interact(() => row.click());
  await spin();
};
