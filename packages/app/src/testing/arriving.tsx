import { interact } from './dom.ts';
import { settleUntil } from './settle.ts';

/**
 * A half loads each of its views at the first draw, and a busy computer needs a while for that: longer than any fixed number of turns.
 * A suite hands {@link ARRIVING} to its `<Suspense>` as the fallback and waits with {@link arrived} until that mark is gone. A name of
 * its own: views say `data-loading` themselves, while they read.
 */
export const ARRIVING = <i data-module-on-its-way="" />;

/** Until the module of `what` is there and drawn. It ends ({@link settleUntil}): after three seconds without it the test fails, by its name. */
export const arrived = async (view: { readonly container: HTMLElement }, what: string): Promise<void> => {
  await settleUntil(
    () => view.container.querySelector('[data-module-on-its-way]') === null,
    `the module of ${what}`,
    interact,
  );
};
