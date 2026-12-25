/** Consent for ending a money hold is the same fresh, subject-bound claim used by held config changes. */
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { requirePairedConfigPerson, claimEveryCallerProof, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { moneyConsentSubject, type MoneyConsent } from '../../../contract/money.ts';

export function requireMoneyConsent(
  call: CallContext,
  task: string,
  consent: MoneyConsent,
  ferret?: string,
  lift = true,
): void {
  requirePairedConfigPerson(call);
  if (ferret === undefined && !lift) return;
  const act = ferret === undefined ? STEP_UP_ACTS.extendLoopMoney : STEP_UP_ACTS.detachLoopFerret;
  const subject = `${moneyConsentSubject(task, consent)}${ferret === undefined ? '' : `:ferret:${ferret}`}`;
  if (!claimEveryCallerProof(call, act, subject))
    throw new ApiError(403, 'Confirm this money choice with your passkey.', 'grant_step_up_required', undefined, {
      demand: {
        capability: 'fleet',
        axis: 'configure',
        act,
        subject,
        summary:
          ferret === undefined
            ? `Allow another run with up to $${consent.amountUsd.toFixed(2)}.`
            : 'Take this ferret out of this run and end its money limit.',
      },
    });
}
