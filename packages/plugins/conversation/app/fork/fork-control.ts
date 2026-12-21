/**
 * What the fork route may do on this device, and the lazy door to the fork dialog. Kept apart from `fork-dialog.tsx` so the
 * menus that OFFER a fork (a message's "⋯", the ferret's Actions ▾) do not carry the form, its API or its styles into the first
 * screen: the dialog is fetched the first time a menu is opened or a fork is asked for.
 */

import { controlState, useViewPlace } from '@ferretry/app';
import type { ComponentProps } from 'react';
import { lazyPiece } from '../lazy-piece.tsx';

/** The route the fork is sent to: what this device may do with it is the form's whole authority. */
const FORK_ROUTE = 'POST /v1/ferrets/:ferretId/fork';

/** What the control for the fork route may do on this device: absent a place (a suite), the daemon's own answer decides. */
export function useForkControl(): { readonly shown: boolean; readonly enabled: boolean; readonly note?: string } {
  const place = useViewPlace();
  return place === null ? { shown: true, enabled: true } : controlState(place.authorityOf(FORK_ROUTE));
}

/** The dialog's props, read off the module without importing it (a static import would put the form in the first screen). */
type ForkDialogProps = ComponentProps<typeof import('./fork-dialog.tsx')['ForkDialog']>;

const loadForkDialog = () => import('./fork-dialog.tsx');

/** Start fetching the dialog (a menu was opened: the person may well pick Fork next). Safe to call any number of times. */
export const prefetchForkDialog = (): void => {
  void loadForkDialog().catch(() => undefined);
};

/**
 * The fork dialog, fetched on first use. A failed fetch draws a small "could not load" row with Reload and Dismiss in that ferret's chat (above the composer) where the
 * form would have been, so the chat it was opened over stays.
 */
export const LazyForkDialog = lazyPiece<ForkDialogProps>(
  () => loadForkDialog().then(module => ({ default: module.ForkDialog })),
  {
    dismiss: props => props.onClose,
    // A dialog: wherever it was opened from, its failure is a row in that ferret's chat above the composer (`LazyNoticeHost`).
    notice: props => props.ferret,
    what: 'the fork form',
  },
);
