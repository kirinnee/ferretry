/** `fy login budget <id>` (docs/budgets.md): a budget is the login's entry in `usage.yaml`, edited through the daemon's checked config write, so other keys and comments survive; a raise or removal is held for the owner. Pure: text in, text out. */
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { type Budget, BUDGET_PERIODS, type BudgetLimit, BudgetSchema, usdWords } from '../../contract/index.ts';

export const LEVELS = ['trigger', 'hard'] as const;

/** One level as typed: dollars, or `off` to remove it. Keyed `daily-trigger` … `weekly-hard`; absent keys are left alone. */
export type BudgetEdit = Readonly<Record<string, number | 'off' | undefined>>;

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

/** The budget after `edit`; `undefined` is no budget at all. Not yet validated. */
export function editedBudget(current: Budget | undefined, edit: BudgetEdit): Budget | undefined {
  const next: Budget = {};
  for (const period of BUDGET_PERIODS) {
    const limit: { trigger?: number; hard?: number } = {};
    for (const level of LEVELS) {
      const typed = edit[`${period}-${level}`];
      const value = typed === undefined ? current?.[period]?.[level] : typed;
      if (value !== undefined && value !== 'off') limit[level] = value;
    }
    if (Object.keys(limit).length > 0) next[period] = limit;
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

/** "daily: trigger $40.00, hard $60.00 · weekly: hard $200.00", or "no budget". */
export function budgetWords(budget: Budget | undefined): string {
  const parts = BUDGET_PERIODS.flatMap(period => {
    const limit: BudgetLimit | undefined = budget?.[period];
    if (limit === undefined) return [];
    return [
      `${period}: ${LEVELS.flatMap(level => (limit[level] === undefined ? [] : [`${level} ${usdWords(limit[level])}`])).join(', ')}`,
    ];
  });
  return parts.length === 0 ? 'no budget' : parts.join(' · ');
}

export const sameBudget = (left: Budget | undefined, right: Budget | undefined): boolean =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** The parsed document's top-level object, or `null` when the text does not parse (or is no mapping). */
function documentOf(text: string): Record<string, unknown> | null {
  const read = readConfigText(text);
  const value = read.ok ? read.read.value : null;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

const budgetsOf = (document: Record<string, unknown>): Record<string, unknown> | undefined =>
  typeof document.budgets === 'object' && document.budgets !== null
    ? (document.budgets as Record<string, unknown>)
    : undefined;

/** The budget `usage.yaml` holds for `login`, or `undefined`; `null` when the file does not parse. */
export function budgetInFile(text: string, login: string): Budget | undefined | null {
  const document = documentOf(text);
  if (document === null) return null;
  const entry = budgetsOf(document)?.[login];
  if (entry === undefined) return undefined;
  const parsed = BudgetSchema.safeParse(entry);
  return parsed.success ? parsed.data : null;
}

/** `usage.yaml` with `login`'s entry in `budgets` made `budget` (or removed when `undefined`). Throws when it cannot be edited. */
export function withLoginBudget(text: string, login: string, budget: Budget | undefined): string {
  const document = documentOf(text);
  if (document === null) throw new BudgetEditError('usage.yaml does not parse; fix it first.');
  const others = { ...budgetsOf(document) };
  delete others[login];
  const next = budget === undefined ? others : { ...others, [login]: budget };
  return setConfigKey(text, 'budgets', Object.keys(next).length === 0 ? undefined : next);
}

export const withTimeZone = (text: string, zone: string): string => setConfigKey(text, 'timeZone', zone);
