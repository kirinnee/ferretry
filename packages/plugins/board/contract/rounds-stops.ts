import { z } from 'zod';

/** Shared by the approval and recovery views; a raise is a held file change. */
export const MONEY_CHANGE_USUAL = 'To change the usual amount, ask a ferret: you confirm it.';

/**
 * WHERE THE NUMBERS LIVE. The breaker (loops) takes both from here, because the contract of loops already imports this one (the other way round
 * would be a circle): the sentence and the rule read the same number. The owner decided on 5 November 2026 that a loop stops after 6 rounds.
 */
export const ROUND_CAP_DEFAULT = 6;
export const ROUNDS_MISSED_LIMIT = 2;

/** The sentence about when rounds stop; the numbers are parameters so a per-project setting can give the real ones. */
export const roundsStopSentence = (cap: number = ROUND_CAP_DEFAULT, missed: number = ROUNDS_MISSED_LIMIT): string =>
  `Rounds stop after ${String(cap)} rounds, or after ${String(missed)} that did not finish.`;

/** One shared sentence for the approval item, task page and Spec tab. */
export const ROUNDS_STOPS = roundsStopSentence();
export const RoundMoneyAllowanceSchema = z.strictObject({
  refusal: z.string().optional(),
  requestedUsd: z.number().positive().optional(),
  settingUsd: z.number().positive(),
  /** Prospective owner-approved amount, still capped by project/machine day settings. */
  maximumUsd: z.number().positive(),
  settingMaximumUsd: z.number().positive(),
  source: z.string(),
  settingSource: z.string(),
});
export type RoundMoneyAllowance = z.infer<typeof RoundMoneyAllowanceSchema>;

export const roundsStops = (money?: RoundMoneyAllowance, useSetting = false, approved = false): string => {
  if (money === undefined) return ROUNDS_STOPS;
  if (money.refusal !== undefined) return `${money.refusal} ${ROUNDS_STOPS}`;
  if (!approved && !useSetting && money.requestedUsd !== undefined && money.requestedUsd > money.settingUsd)
    return `The spec asks for $${money.requestedUsd.toFixed(2)}. The usual is $${money.settingMaximumUsd.toFixed(2)}. Approving here with your passkey allows $${money.maximumUsd.toFixed(2)}; any other yes allows $${money.settingMaximumUsd.toFixed(2)}. ${ROUNDS_STOPS}`;
  const usd = useSetting ? money.settingMaximumUsd : money.maximumUsd;
  const source = useSetting ? money.settingSource : money.source;
  return `May use up to $${usd.toFixed(2)}${source === 'spec' ? '' : ` (${source})`}. ${ROUNDS_STOPS}`;
};

export const loopMoneyApprovalSubject = (task: string, version: number, usd: number): string =>
  `${task}:v${String(version)}:usd${String(Math.round(usd * 1_000_000))}`;
