import { act } from 'react';

/** The Pack page opens as the tree; most page tests are about the nested list, so they press List first. */
export const showList = async (container: HTMLElement): Promise<void> => {
  const button = [...container.querySelectorAll<HTMLElement>('[data-pack-switch] button')].find(
    node => node.textContent === 'List',
  );
  if (button === undefined) throw new Error('no List button');
  await act(async () => {
    button.click();
  });
};
