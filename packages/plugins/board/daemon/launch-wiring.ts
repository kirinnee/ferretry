/**
 * What Board adds to every launch (`launch.parts`), made from what the kernel holds: its compaction lines, the planning
 * skill (docs/planning-skill.md) and what other plugins tell the ferret of a task (`borders.ts`). One place builds them, so `index.ts` carries one line and a new launch part adds a line here.
 */
import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { PlanningSkillTree } from './adapters/planning-skill-tree.ts';
import { boardCompactionParts } from './lib/compaction.ts';
import { type BorderPorts, borderLaunchSource } from './lib/work/borders.ts';
import { planningLaunchSource } from './lib/work/planning-skill/parts.ts';

export function boardLaunchParts(
  kernel: Pick<KernelPorts, 'state' | 'roots' | 'log'>,
  planningSkill: StateFileDef,
  borders: BorderPorts,
): readonly { readonly id: string; readonly item: LaunchPartSource }[] {
  const tree = new PlanningSkillTree(kernel.state, kernel.roots, planningSkill);
  return [
    { id: 'board-compaction', item: boardCompactionParts() },
    {
      id: 'board-planning',
      item: planningLaunchSource({ tree: async () => await tree.tree(), warn: sentence => kernel.log.warn(sentence) }),
    },
    { id: 'board-borders', item: borderLaunchSource(borders) },
  ];
}
