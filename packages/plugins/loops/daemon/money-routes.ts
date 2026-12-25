import { ApiError } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { MoneyEndpoints, type MoneyConsent, type MoneySnapshot } from '../contract/money.ts';
import { restate } from './lib/restate.ts';
import { requireMoneyConsent } from './lib/rounds/money-consent.ts';

interface MoneyControls {
  snapshot(task: string): Promise<MoneySnapshot>;
  allow(task: string, consent: MoneyConsent): Promise<void>;
  detach(task: string, consent: MoneyConsent, ferret: string): Promise<void>;
  /** The ferret's call name, for the passkey sentence; absent when it is not known (the id is said instead). */
  label?(ferret: string): Promise<string | undefined>;
}

const matches = (snapshot: MoneySnapshot, consent: MoneyConsent): void => {
  if (
    snapshot.generation !== consent.generation ||
    snapshot.version !== consent.version ||
    snapshot.amountUsd !== consent.amountUsd
  )
    throw new ApiError(409, 'The run, spec version or money amount changed. Read it again.', 'version-conflict');
};

export function moneyRoutes(money: MoneyControls) {
  return serveEndpoints(
    MoneyEndpoints,
    {
      money: async ({ params }) => await money.snapshot(params.task),
      allowMoney: async ({ call, params, body }) => {
        const snapshot = await money.snapshot(params.task);
        matches(snapshot, body);
        requireMoneyConsent(call, params.task, body, undefined, body.amountUsd > snapshot.settingUsd);
        await money.allow(params.task, body);
        return {
          ok: true as const,
          sentence:
            'More money is allowed at the amount shown. Choose More rounds on the task to start again; today’s spend still counts.',
        };
      },
      detachMoney: async ({ call, params, body }) => {
        matches(await money.snapshot(params.task), body);
        requireMoneyConsent(call, params.task, body, body.ferret);
        await money.detach(params.task, body, body.ferret);
        return {
          ok: true as const,
          sentence: 'This ferret is out of the run. Its work is kept; it is now outside this run’s money limit.',
        };
      },
    },
    detachMoney: async ({ call, params, body }) => {
      const shown = await money.snapshot(params.task);
      matches(shown, body);
      const who = await money.label?.(body.ferret).catch(() => undefined);
      requireMoneyConsent(call, params.task, body, body.ferret, true, {
        ...(who === undefined ? {} : { who }),
        limitUsd: shown.settingUsd,
      });
      await money.detach(params.task, body, body.ferret);
      return {
        ok: true as const,
        sentence: 'This ferret is out of the run. Its work is kept; it is now outside this run’s money limit.',
      };
    },
    },
    restate,
  );
}
