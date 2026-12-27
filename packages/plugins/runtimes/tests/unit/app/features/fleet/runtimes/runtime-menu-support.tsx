/**
 * The acts of one runtime (Make default, Rename, Remove) live on the runtime's OWN page now: a row of the Runtimes page has only an Open link.
 * These helpers do what a person does: press Open on the row (or follow its link), then press the act's button on the page.
 */
import { interact, must } from '../../../../support/dom.ts';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

export type RuntimeAction = 'make-default' | 'rename' | 'remove';

/** Follows a runtime row's Open link: the address changes and the tab reads it, as the shell does. */
export const openRuntimePage = async (container: ParentNode, name: string): Promise<void> => {
  const href =
    container.querySelector<HTMLAnchorElement>(`a[data-runtime-row="${name}"]`)?.getAttribute('href') ??
    `#machines/studio-mac/runtimes/${name}`;
  await interact(() => {
    window.location.hash = href;
    window.dispatchEvent(new window.Event('hashchange'));
  });
  await settle();
};

const selectorOf = (name: string, action: RuntimeAction): string =>
  action === 'make-default'
    ? '[data-runtime-make-default]'
    : action === 'rename'
      ? `[data-runtime-rename="${name}"]`
      : `[data-runtime-remove="${name}"]`;

/** A runtime page's button for an act (opens the page first when the list is showing). */
export const pageButton = async (
  container: ParentNode,
  name: string,
  action: RuntimeAction,
): Promise<HTMLButtonElement | null> => {
  if (container.querySelector(`[data-runtime-page="${name}"]`) === null) await openRuntimePage(container, name);
  return container.querySelector<HTMLButtonElement>(selectorOf(name, action));
};

/** Opens the runtime's page and presses the act's button, as a person would. */
export const chooseRuntimeAction = async (
  container: ParentNode,
  name: string,
  action: RuntimeAction,
): Promise<void> => {
  const button = must(await pageButton(container, name, action), `${action} on ${name}'s page`);
  await interact(() => button.click());
  await settle();
};
