import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';

/**
 * Whether a ferret that changed has ended. Its end closes NO individual page: the machine has one Chrome per identity that
 * every ferret's pages share, so the end closes that whole browser only when nobody but ferrets ever used it and nothing
 * else holds it (`BrowserSubsystem.endSession`); otherwise the idle clock reclaims it later.
 *
 * A move of a LIVE ferret stops its pane and relaunches the SAME ferret, and Ferrets says `stopped` in between. That
 * stop carries `replacing`, and it is not an end: the ferret's pages are still its own when it is back.
 */
export const keepsNoPages = ({ change, replacing }: Pick<FerretChangedPayload, 'change' | 'replacing'>): boolean =>
  (change === 'stopped' && replacing !== true) || change === 'archived' || change === 'removed';
