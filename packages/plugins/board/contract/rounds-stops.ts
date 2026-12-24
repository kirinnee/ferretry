import { z } from 'zod';

/** Shared by the approval and recovery views; a raise is a held file change. */
export const MONEY_CHANGE_USUAL = 'To change the usual amount, ask a ferret: you confirm it.';

/** One shared sentence for the approval item, task page and Spec tab. */
export const ROUNDS_STOPS = 'Rounds stop after 5 rounds, or after 2 that did not finish.';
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
