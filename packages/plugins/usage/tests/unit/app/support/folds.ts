import { beforeEach } from 'bun:test';
import { forgetFoldStores } from '@ferretry/app/ui';
import { interact } from '@ferretry/app/testing';

/**
 * Every section of a page starts CLOSED and the choice is remembered on the device, so a suite starts each test with nothing
 * remembered, as a new visit. Call once at the top of a suite, next to its other hooks.
 */
export const startClosed = (): void => {
  beforeEach(() => {
    forgetFoldStores();
    try {
      window.localStorage.clear();
    } catch {
      // No storage in this window: nothing is remembered anyway.
    }
  });
};

/** Opens every section the way a person does: the page's one "Open all". */
export const openAllSections = async (container: HTMLElement): Promise<void> => {
  const button = container.querySelector('[data-fold-open-all]') as HTMLElement | null;
  if (button === null) throw new Error('this page has no "Open all"');
  if (button.textContent === 'Open all') await interact(() => button.click());
};

/** Opens one section by its id, by tapping its heading. */
export const openSection = async (container: HTMLElement, id: string): Promise<void> => {
  const toggle = container.querySelector(`[data-fold="${id}"] [data-fold-toggle]`) as HTMLElement | null;
  if (toggle === null) throw new Error(`no section "${id}"`);
  if (toggle.getAttribute('aria-expanded') !== 'true') await interact(() => toggle.click());
};
