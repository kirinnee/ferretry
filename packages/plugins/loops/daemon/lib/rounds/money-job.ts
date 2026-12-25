/**
 * The money look is its OWN kernel job. It used to run only at the start of the rounds job, which then awaits the commands of a task's
 * spec (up to ten minutes each): for that long no other run was looked at and no money stop was made. The rounds job still calls the
 * same look (a start or a verdict kicks it), and a call while one is running shares it (`MoneyService.tick`), so two jobs never make two looks.
 */
import { seconds } from '@ferretry/std';
import type { MoneyService } from './money-service.ts';

export const MONEY_JOB = 'loops-money';
const MONEY_TICK_SECONDS = 15;

export function moneyJob(input: {
  readonly money: Pick<MoneyService, 'tick'>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}) {
  return {
    id: MONEY_JOB,
    schedule: { every: seconds(MONEY_TICK_SECONDS) },
    run: async (): Promise<void> => {
      try {
        await input.money.tick();
      } catch (error) {
        input.warn('money could not be looked at; each start still checks first', { error: String(error) });
      }
    },
  };
}
