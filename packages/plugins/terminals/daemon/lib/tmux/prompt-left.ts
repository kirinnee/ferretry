import { runnerDeliveryFailure } from '@ferretry/core-ferrets/contract';

/**
 * What a failed delivery of a first prompt left. Only a failure the runner itself classes as having typed NOTHING is
 * `not-typed`; an unconfirmed one, and anything unclassified, may have put the text in the pane.
 */
export function promptLeft(error: unknown): 'not-typed' | 'unknown' {
  const failure = runnerDeliveryFailure(error);
  return failure === undefined || failure.kind === 'unconfirmed' ? 'unknown' : 'not-typed';
}
