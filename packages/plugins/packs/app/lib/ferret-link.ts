/**
 * OPENING A FERRET FROM THE PACK, WITHOUT LEAVING THE PAGE. A ferret's chat is a screen of the app, so a helper's name goes
 * there through the shell's router: the page is not loaded again, and a voice call in progress keeps going. The address is
 * spelled by the shell's route table (`chatTarget`) and never by this half.
 *
 * Leaving goes through the shell's "Leave without saving?" guard (`useAskBeforeLeaving`), as its own links and Back do, so words
 * typed in a form on this page are never dropped without a question.
 *
 * Only where there is NO router (a harness or a test that draws the panel on its own) does it fall back to a new page load: the
 * one `location.assign` of this half, with its reason named in `scripts/validate/no-location-navigation.test.ts`.
 */
import { useCallback, useMemo } from 'react';
import { useAskBeforeLeaving, useOptionalRouter, useScreenHref } from '../ui.ts';
import { chatTarget } from './chat-link.ts';

export interface FerretLink {
  /** The address of a ferret's chat on this machine, for a real link (new tab, copy address); `undefined` when the shell has none. */
  readonly hrefOf: (ferret: string) => string | undefined;
  /**
   * Opens it: `false` only when the shell has no page for it, so the caller can say so instead of opening nothing. `true` means a
   * page exists and the move was started OR asked about: with unsaved words on the page it answers "Leave without saving?" first.
   */
  readonly open: (ferret: string) => boolean;
}

/** The links of one machine's ferrets (`daemon` is the machine a pack was read from). */
export function useFerretLink(daemon: string | undefined): FerretLink {
  const screenHref = useScreenHref();
  const router = useOptionalRouter();
  const leave = useAskBeforeLeaving();
  const hrefOf = useCallback((ferret: string) => chatTarget(screenHref, daemon, ferret), [screenHref, daemon]);
  const open = useCallback(
    (ferret: string): boolean => {
      const to = hrefOf(ferret);
      if (to === undefined) return false;
      if (router === null) window.location.assign(to);
      else leave(() => router.navigate(to));
      return true;
    },
    [hrefOf, router, leave],
  );
  return useMemo(() => ({ hrefOf, open }), [hrefOf, open]);
}
