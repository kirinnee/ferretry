/** Settings and spec text meet only here; Board receives data, never a dependency on Loops. */
import type { RoundMoneySource } from '@ferretry/plugin-board/contract';
import { effectiveLimits, type EffectiveLimits, type Limit } from '../../../contract/effective.ts';
import { readSpecMoney } from '../../../contract/round-spec.ts';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  type MachineLoopCeiling,
  type ProjectLoopSettings,
} from '../../../contract/limits.ts';
import type { TaskFacts } from './ports.ts';

const displayed = (limits: EffectiveLimits): Limit =>
  [limits.runUsd, limits.loopUsdPerDay, limits.projectUsdPerDay, limits.machineUsdPerDay].reduce((a, b) =>
    b.value < a.value ? b : a,
  );
const SOURCE_WORDS: Readonly<Record<Limit['setBy'], string>> = {
  spec: 'spec',
  project: 'the project’s setting',
  machine: 'the machine’s day limit',
  loop: 'the task’s setting',
};
const sourceWords = (limit: Limit): string => SOURCE_WORDS[limit.setBy];

export function moneyViews(input: {
  readonly project: (project: string) => ProjectLoopSettings | undefined;
  readonly machine: () => MachineLoopCeiling | undefined;
}): {
  readonly view: RoundMoneySource;
  readonly effective: (facts: Pick<TaskFacts, 'project' | 'specMarkdown' | 'ownerMoneyApproved'>) => EffectiveLimits;
} {
  const limits = (project: string, markdown: string, ownerMoneyApproved: boolean): EffectiveLimits => {
    const amount = readSpecMoney(markdown);
    return effectiveLimits(
      { budget: {}, stop: {} },
      input.project(project) ?? DEFAULT_PROJECT_LOOP_SETTINGS,
      input.machine() ?? DEFAULT_MACHINE_LOOP_CEILING,
      amount.ok && amount.value !== undefined ? { maxUsd: amount.value, ownerMoneyApproved } : undefined,
    );
  };
  return {
    effective: facts => limits(facts.project, facts.specMarkdown ?? '', facts.ownerMoneyApproved === true),
    view: {
      read: (project, markdown) => {
        const amount = readSpecMoney(markdown);
        const setting = effectiveLimits(
          { budget: {}, stop: {} },
          input.project(project) ?? DEFAULT_PROJECT_LOOP_SETTINGS,
          input.machine() ?? DEFAULT_MACHINE_LOOP_CEILING,
        );
        const base = displayed(setting);
        const named = limits(project, markdown, true);
        const maximum = displayed(named);
        return {
          ...(!amount.ok
            ? { refusal: amount.error.join(' ') }
            : amount.value === undefined
              ? {}
              : { requestedUsd: amount.value }),
          settingUsd: Math.min(setting.runUsd.value, setting.loopUsdPerDay.value),
          maximumUsd: maximum.value,
          settingMaximumUsd: base.value,
          source: sourceWords(maximum),
          settingSource: sourceWords(base),
        };
      },
    },
  };
}
