import { isRecordedHarnessKey, type LaunchPart, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { SharedTree } from '@ferretry/kernel/contract';
import { PLANNING_SKILL_INSTRUCTION, PLANNING_SKILL_NAME } from './text.ts';

/** The `instruction` part's id: one line, the same for a lead and a sub-ferret. */
export const PLANNING_INSTRUCTION_ID = 'board-planning';

/** The one sentence a failed launch says: a stable reason, never the store's own words (they can carry a path). */
export const PLANNING_SKILL_WARNING =
  'Board: a ferret started without the planning skill: its folder could not be written or shared';

/**
 * What a launch gets for planning: the `ferretry-planning` skill (a shared folder, which the harness links into the ferret's
 * home) and the one line that sends the ferret to read it. Both harnesses load a skill folder from the home, so both get it.
 * A harness the family table does not record gets neither, and so does a launch with no folder to share: a line that points at
 * a skill the ferret cannot find is worse than no line.
 */
export function planningParts(harness: string, tree: SharedTree | undefined): readonly LaunchPart[] {
  if (!isRecordedHarnessKey(harness) || tree === undefined) return [];
  return [
    { kind: 'skill', name: PLANNING_SKILL_NAME, tree },
    { kind: 'instruction', id: PLANNING_INSTRUCTION_ID, text: PLANNING_SKILL_INSTRUCTION },
  ];
}

export interface PlanningLaunchDeps {
  /** The folder to share for this launch (writing it first when it is missing or stale). */
  readonly tree: () => Promise<SharedTree>;
  readonly warn: (sentence: string) => void;
}

/**
 * The `launch.parts` source: an ADDITION to a launch, never a condition of it. A folder that cannot be written or shared
 * starts the ferret without the skill and says so with one stable sentence: no path, no store message.
 */
export function planningLaunchSource(deps: PlanningLaunchDeps): LaunchPartSource {
  return {
    parts: async spec => {
      if (!isRecordedHarnessKey(spec.harness)) return [];
      try {
        return planningParts(spec.harness, await deps.tree());
      } catch {
        deps.warn(`${PLANNING_SKILL_WARNING} (ferret ${spec.ferret})`);
        return [];
      }
    },
  };
}
