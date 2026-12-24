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

/** Said (stderr, exit 1) to a ferret that asks for a change: a budget is the owner's, and nothing was sent. */
export const OWNER_ONLY_WORDS =
  'Only the owner can change a budget. Nothing was changed.\nAsk the owner to run the same command, or to change it in Settings.';

/**
 * Said when `GET /v1/usage/budgets` answers in a shape of neither view (a daemon of another version). The FIRST read adds
 * "Nothing was changed." ({@link UNREADABLE_FIRST_READ_WORDS}); a read again after a 409 never does: a save may have been made.
 */
export const UNREADABLE_WORDS =
  "fy could not read the budgets: the daemon's answer is not one this fy understands (is the daemon a different version, or does usage.yaml name a login id longer than 64 characters?).";

/** The first read found nothing it could use, so nothing was sent. */
export const UNREADABLE_FIRST_READ_WORDS = `${UNREADABLE_WORDS} Nothing was changed.`;

/**
 * What a FERRET may be told about one login, from its own view (`{budgets:[{login, paused}]}`): paused or not, and for a login
 * that is not in the view only what a ferret can see. Never an amount, a limit or "no budget" (it cannot know).
 */
export function ferretLoginWords(
  id: string,
  view: { readonly budgets: readonly { readonly login: string; readonly paused: boolean }[] },
): string {
  const seen = view.budgets.find(entry => entry.login === id);
  return seen === undefined
    ? `${id}: nothing to say here. A ferret can see only the budgeted logins its own ferrets run on.`
    : `${id}: ${seen.paused ? 'paused' : 'not paused'}. A ferret sees only whether a login is paused; its limits are the owner's.`;
}

/** The same facts for `--json`: nothing is invented for what a ferret cannot know. */
export const ferretLoginFacts = (
  id: string,
  view: { readonly budgets: readonly { readonly login: string; readonly paused: boolean }[] },
): { readonly login: string; readonly seen: boolean; readonly paused?: boolean } => {
  const seen = view.budgets.find(entry => entry.login === id);
  return seen === undefined ? { login: id, seen: false } : { login: id, seen: true, paused: seen.paused };
};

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
