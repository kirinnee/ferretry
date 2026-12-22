/**
 * WHAT THE FILE ON DISK SAYS about budgets (docs/budgets.md), READ ONLY: the `budgets` key of `usage.yaml` and its
 * `timeZone`. The editor never writes this text any more (a save is one login's entry sent to `PATCH /v1/usage/budget`,
 * `budget-save-client.ts`); it reads it to SAY what waits for the owner, because a change that waits is the text on disk
 * while what is in effect is what the daemon meters by (`GET /v1/usage/budgets`).
 *
 * Pure: text in, values out. `null` means the file does not parse (a person fixes it by hand).
 */

import { readConfigText } from '@ferretry/std/yaml';
import { BudgetSchema } from '../../contract/index.ts';
import type { BudgetLimits } from './budget-model.ts';

const rootOf = (text: string): Readonly<Record<string, unknown>> | null => {
  const read = readConfigText(text);
  const value = read.ok ? read.read.value : null;
  return value === null || typeof value !== 'object' ? null : (value as Record<string, unknown>);
};

/** The budget the text names for `login`: `undefined` when it names none, `null` when the text does not parse or the entry is not a budget. */
export const readLoginBudget = (text: string, login: string): BudgetLimits | undefined | null => {
  const root = rootOf(text);
  if (root === null) return null;
  const budgets = root.budgets;
  if (typeof budgets !== 'object' || budgets === null) return undefined;
  const entry = (budgets as Record<string, unknown>)[login];
  if (entry === undefined) return undefined;
  const parsed = BudgetSchema.safeParse(entry);
  return parsed.success ? parsed.data : null;
};

/** Whether the text names `publicFeed`: `undefined` when it names none or does not parse. */
export const readPublicFeed = (text: string): boolean | undefined => {
  const feed = rootOf(text)?.publicFeed;
  return typeof feed === 'boolean' ? feed : undefined;
};

/**
 * The zone `usage.yaml` names: `undefined` when it names none (budgets then count in the host's own zone),
 * `null` when the file does not parse.
 */
export const readMachineTimeZone = (text: string): string | undefined | null => {
  const root = rootOf(text);
  if (root === null) return null;
  const zone = root.timeZone;
  return typeof zone === 'string' && zone !== '' ? zone : undefined;
};
