import type { ChosenFerretAccount } from '@ferretry/core-ferrets/contract';

/**
 * What a blank model box starts on, in one sentence: the default the picker shows, else the tool's own; never a promise about a model
 * that is not named.
 */
export const startsOnWords = (account: Pick<ChosenFerretAccount, 'defaultModel' | 'ownDefault'>): string =>
  account.defaultModel !== null
    ? `Starts on ${account.defaultModel} unless you pick another.`
    : account.ownDefault === true
      ? "Starts on the tool's own default unless you pick another."
      : 'Used unless you pick another.';
