/**
 * What Board adds to every launch (`launch.parts`), made from what the kernel holds: its compaction lines and the planning
 * skill (docs/planning-skill.md). One place builds them, so `index.ts` carries one line and a new launch part adds a line here.
 */
import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { PlanningSkillTree } from './adapters/planning-skill-tree.ts';
import { boardCompactionParts } from './lib/compaction.ts';
import { planningLaunchSource } from './lib/work/planning-skill/parts.ts';

/** Work mode at a launch: whether the ferret has it on (a helper follows its lead) and the one place a new ferret's tick is written. */
export interface WorkModeLaunch {
  readonly on: (ferret: string) => Promise<boolean>;
  readonly adopt: (ferret: string, on: boolean) => Promise<void>;
}

export function boardLaunchParts(
  kernel: Pick<KernelPorts, 'state' | 'roots' | 'log'>,
  planningSkill: StateFileDef,
  work?: WorkModeLaunch,
): readonly { readonly id: string; readonly item: LaunchPartSource }[] {
  const tree = new PlanningSkillTree(kernel.state, kernel.roots, planningSkill);
  return [
    ...(work === undefined
      ? []
      : [
          {
            id: 'board-modes',
            item: {
              parts: async () => [],
              // With Work off the ferret is not given the work texts at all (a helper follows its lead, which `on` already walks up to).
              without: async ({ ferret }: { readonly ferret: string }) =>
                (await work.on(ferret).catch(() => true)) ? [] : ['board'],
              adopt: async (ferret: string, modes: Readonly<Record<string, boolean>>) => {
                if (modes.work !== undefined) await work.adopt(ferret, modes.work);
              },
            } satisfies LaunchPartSource,
          },
        ]),
    { id: 'board-compaction', item: boardCompactionParts() },
    {
      id: 'board-planning',
      item: planningLaunchSource({ tree: async () => await tree.tree(), warn: sentence => kernel.log.warn(sentence) }),
    },
  ];
}
