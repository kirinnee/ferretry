import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';

/**
 * Whether a ferret that changed has ended. Its end closes NO individual page: the machine has one Chrome per identity that
 * every ferret's pages share, so the end only asks the close gate (`./close-gate.ts`) whether that whole browser may go.
 *
 * A move of a LIVE ferret stops its pane and relaunches the SAME ferret, and Ferrets says `stopped` in between. That
 * stop carries `replacing`, and it is not an end: the ferret's pages are still its own when it is back.
 */
export const keepsNoPages = ({ change, replacing }: Pick<FerretChangedPayload, 'change' | 'replacing'>): boolean =>
  (change === 'stopped' && replacing !== true) || change === 'archived' || change === 'removed';
