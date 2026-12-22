/**
 * `fy login budget <id>` (docs/budgets.md): the words and the edit. A budget is the login's entry in the `budgets` key of
 * `usage.yaml`; it is saved ONE LOGIN at a time through `PATCH /v1/usage/budget`, so every other key and every comment the owner
 * wrote survives, and adding or lowering a limit applies at once while raising or removing one is held for the owner.
 *
 * Pure: values in, values out.
 */
import { type Budget, type BudgetLimit, usdWords } from '../../contract/index.ts';

/** One level as typed: dollars, `off` to remove it, or not given. */
type LevelInput = number | 'off' | undefined;

export interface BudgetEdit {
  readonly dailyTrigger?: LevelInput;
  readonly dailyHard?: LevelInput;
  readonly weeklyTrigger?: LevelInput;
  readonly weeklyHard?: LevelInput;
  readonly clear?: boolean;
}

/** A refusal said in a sentence the verb prints. */
export class BudgetEditError extends Error {}

/** A level flag's value: a positive dollar amount, or `off`. */
export function parseLevel(flag: string, text: string): number | 'off' {
  if (text.trim().toLowerCase() === 'off') return 'off';
  const amount = Number(text.replace(/^\$/u, ''));
  if (!Number.isFinite(amount) || amount <= 0)
    throw new BudgetEditError(`--${flag} takes a dollar amount above 0 (40, 12.50) or "off"; "${text}" is neither.`);
  return amount;
}

const level = (current: number | undefined, input: LevelInput): number | undefined =>
  input === undefined ? current : input === 'off' ? undefined : input;

const limitOf = (trigger: number | undefined, hard: number | undefined): BudgetLimit | undefined =>
  trigger === undefined && hard === undefined
    ? undefined
    : { ...(trigger === undefined ? {} : { trigger }), ...(hard === undefined ? {} : { hard }) };

/** The budget after `edit`, from `current`; `undefined` is no budget at all. Not yet validated. */
export function editedBudget(current: Budget | undefined, edit: BudgetEdit): Budget | undefined {
  if (edit.clear === true) return undefined;
  const daily = limitOf(level(current?.daily?.trigger, edit.dailyTrigger), level(current?.daily?.hard, edit.dailyHard));
  const weekly = limitOf(
    level(current?.weekly?.trigger, edit.weeklyTrigger),
    level(current?.weekly?.hard, edit.weeklyHard),
  );
  return daily === undefined && weekly === undefined
    ? undefined
    : { ...(daily === undefined ? {} : { daily }), ...(weekly === undefined ? {} : { weekly }) };
}

const limitWords = (name: string, limit: BudgetLimit | undefined): string[] =>
  limit === undefined
    ? []
    : [
        `${name}: ${[
          ...(limit.trigger === undefined ? [] : [`trigger ${usdWords(limit.trigger)}`]),
          ...(limit.hard === undefined ? [] : [`hard ${usdWords(limit.hard)}`]),
        ].join(', ')}`,
      ];

/** "daily: trigger $40.00, hard $60.00 · weekly: hard $200.00", or "no budget". */
export function budgetWords(budget: Budget | undefined): string {
  const parts = [...limitWords('daily', budget?.daily), ...limitWords('weekly', budget?.weekly)];
  return parts.length === 0 ? 'no budget' : parts.join(' · ');
}

export const sameBudget = (left: Budget | undefined, right: Budget | undefined): boolean =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** The budget IN EFFECT for a login, from the standing the daemon meters by (`GET /v1/usage/budgets`); `undefined` when it has none. */
export function budgetOfStanding(
  standing: { readonly daily?: BudgetLevels | undefined; readonly weekly?: BudgetLevels | undefined } | undefined,
): Budget | undefined {
  if (standing === undefined) return undefined;
  const daily = limitOf(standing.daily?.trigger, standing.daily?.hard);
  const weekly = limitOf(standing.weekly?.trigger, standing.weekly?.hard);
  return daily === undefined && weekly === undefined
    ? undefined
    : { ...(daily === undefined ? {} : { daily }), ...(weekly === undefined ? {} : { weekly }) };
}

interface BudgetLevels {
  readonly trigger?: number | undefined;
  readonly hard?: number | undefined;
}
