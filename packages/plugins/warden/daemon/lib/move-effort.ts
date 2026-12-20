import { loginMoveEffort } from '@ferretry/core-ferrets/contract';
import type { FleetRuntimeView } from './foreign-pack.ts';

/** Ask the same effort rule as core's login-move plan, using the exact available row ranking established. */
export function moveEffortRefusal(runtime: FleetRuntimeView, model: string, effort?: string): string | undefined {
  if (effort === undefined) return undefined;
  const row =
    runtime.models?.choices.find(choice => choice.id === model) ??
    runtime.modelSet.models?.find(choice => choice.id === model);
  const planned = loginMoveEffort(
    effort,
    row === undefined
      ? undefined
      : {
          catalog: runtime.models !== undefined,
          efforts: row.efforts ?? [],
        },
  );
  return planned === effort ? undefined : runtime.name + ' would not keep effort ' + effort;
}
