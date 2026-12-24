import { z } from 'zod';

/** One shared sentence for the approval item, task page and Spec tab. */
export const ROUNDS_STOPS = 'Rounds stop after 5 rounds, or after 2 that did not finish.';
export const RoundMoneyAllowanceSchema = z.strictObject({
  requestedUsd: z.number().positive().optional(),
  settingUsd: z.number().positive(),
  /** Prospective owner-approved amount, still capped by project/machine day settings. */
  maximumUsd: z.number().positive(),
  settingMaximumUsd: z.number().positive(),
  source: z.string(),
  settingSource: z.string(),
});
export type RoundMoneyAllowance = z.infer<typeof RoundMoneyAllowanceSchema>;

export const roundsStops = (money?: RoundMoneyAllowance, useSetting = false): string => {
  if (money === undefined) return ROUNDS_STOPS;
  const usd = useSetting ? money.settingMaximumUsd : money.maximumUsd;
  const source = useSetting ? money.settingSource : money.source;
  return `May use up to $${usd.toFixed(2)}${source === 'spec' ? '' : ` (${source})`}. ${ROUNDS_STOPS}`;
};

export const loopMoneyApprovalSubject = (task: string, version: number, usd: number): string =>
  `${task}:v${String(version)}:usd${String(Math.round(usd * 1_000_000))}`;
