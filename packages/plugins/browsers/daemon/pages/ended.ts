import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';

/**
 * Whether a ferret that changed has ended, so every page it holds is closed. Nothing else closes them: the machine has
 * one Chrome per identity that every ferret's pages share, and it goes only when it is idle, so the pages of a ferret
 * nobody will drive again kept it (and what they run) alive.
 *
 * A move of a LIVE ferret stops its pane and relaunches the SAME ferret, and Ferrets says `stopped` in between. That
 * stop carries `replacing`, and it is not an end: the ferret's pages are still its own when it is back.
 */
export const keepsNoPages = ({ change, replacing }: Pick<FerretChangedPayload, 'change' | 'replacing'>): boolean =>
  (change === 'stopped' && replacing !== true) || change === 'archived' || change === 'removed';
