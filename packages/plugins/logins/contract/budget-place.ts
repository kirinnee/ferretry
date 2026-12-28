import { yamlKey } from '@ferretry/std/yaml';
import type { LoginFile } from './index.ts';

/** The periods a budget may name, in the order they are written. */
const PERIODS = ['daily', 'weekly'] as const;
const LEVELS = ['trigger', 'hard'] as const;
type Period = (typeof PERIODS)[number];
type Level = (typeof LEVELS)[number];
type Budget = Partial<Record<Period, Partial<Record<Level, number>>>>;

/** An amount as it was written: two places when that is the same number, else the number itself (never rounded). */
export const exactAmount = (amount: number): string =>
  Number(amount.toFixed(2)) === amount ? amount.toFixed(2) : String(amount);

const limitsOf = (budget: unknown): Budget => (budget !== null && typeof budget === 'object' ? (budget as Budget) : {});

/**
 * The lines to write in config/usage.yaml for the limits a login file names, with the login's id and exact amounts: `budgets:` at
 * column 0, the id at 2, the period at 4, so they are valid YAML beside the file's own `timeZone:`.
 */
export function usageYamlLines(id: string, budget: unknown): string {
  const limits = limitsOf(budget);
  const periods = PERIODS.flatMap(period => {
    const level = limits[period];
    const parts = LEVELS.flatMap(name => (level?.[name] === undefined ? [] : [`${name}: ${exactAmount(level[name])}`]));
    return parts.length === 0 ? [] : [`    ${period}: { ${parts.join(', ')} }`];
  });
  return ['budgets:', `  ${yamlKey(id)}:`, ...periods].join('\n');
}

const hasLimit = (budget: Budget): boolean =>
  PERIODS.some(period => LEVELS.some(l => budget[period]?.[l] !== undefined));

/** Whether a limit is newly written or changed: one in `after` that `before` did not have at that amount. Taking one out is not. */
function putsOrChanges(before: Budget, after: Budget): boolean {
  return PERIODS.some(period =>
    LEVELS.some(l => after[period]?.[l] !== undefined && after[period]?.[l] !== before[period]?.[l]),
  );
}

/** `refuses` of a login file: a NEW or CHANGED `budget` there is refused, because only config/usage.yaml is measured. */
export function budgetRefusal(
  before: Pick<LoginFile, 'budget'> | undefined,
  after: Pick<LoginFile, 'budget'>,
  id = 'this login',
): readonly { message: string; fix: string }[] {
  const written = limitsOf(after.budget);
  if (!hasLimit(written) || !putsOrChanges(limitsOf(before?.budget), written)) return [];
  return [
    {
      message: `Limits live in one place: config/usage.yaml. Write them there:\n${usageYamlLines(id, written)}`,
      fix: 'put the limit in config/usage.yaml as shown (if it already has `budgets:`, add the login under the `budgets` you already have), and leave `budget` out of this login file',
    },
  ];
}

/** `notes` of a login file that already has one: it still loads, and it says the limit does nothing and what to do. */
export function budgetNote(written: unknown, id = 'this login'): readonly { message: string; fix: string }[] {
  const budget = limitsOf((written as { budget?: unknown } | null)?.budget);
  if (!hasLimit(budget)) return [];
  return [
    {
      message: `This limit is not in effect. Limits live in config/usage.yaml:\n${usageYamlLines(id, budget)}`,
      fix: 'Write the limit in config/usage.yaml (if it already has `budgets:`, add the login under the `budgets` you already have), then take `budget` out of this file.',
    },
  ];
}
