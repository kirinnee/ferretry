import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';

/**
 * Whether a ferret that changed has ended, so every page it holds is closed. Nothing else closes them: the machine has
 * one Chrome per identity that every ferret's pages share, and it goes only when it is idle, so the pages of a ferret
 * nobody will drive again kept it (and what they run) alive. A restart of a live ferret never says `stopped`.
 */
export const keepsNoPages = ({ change }: Pick<FerretChangedPayload, 'change'>): boolean =>
  change === 'stopped' || change === 'archived' || change === 'removed';
