import { isRecordedHarnessKey, type LaunchPart, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { SharedTree } from '@ferretry/kernel/contract';

/**
 * One `skill` part per tool the ferret's project has installed, named by the tool and carrying the shared skill folder. A
 * tool whose folder the store does not hold contributes nothing (an install can outlive a hand-deleted skill), and a tool two
 * installs share is one skill. Inert: a part is a name and a folder; nothing about the install's secrets travels with it.
 */
export async function toolSkillParts(
  harness: string,
  tools: readonly string[],
  tree: (tool: string) => Promise<SharedTree | undefined>,
): Promise<readonly LaunchPart[]> {
  // The harnesses that load a skill folder from a ferret's home are the two the harness family table has a row for.
  if (!isRecordedHarnessKey(harness)) return [];
  const parts: LaunchPart[] = [];
  for (const tool of new Set(tools)) {
    const shared = await tree(tool);
    if (shared !== undefined) parts.push({ kind: 'skill', name: tool, tree: shared });
  }
  return parts;
}

export interface ToolLaunchDeps {
  /** The tools a ferret working in this folder starts with (its project's installs). */
  readonly toolsFor: (folder: string) => Promise<readonly string[]>;
  readonly tree: (tool: string) => Promise<SharedTree | undefined>;
  readonly warn: (sentence: string) => void;
}

/**
 * The `launch.parts` source: an ADDITION to a launch, never a condition of it. A store that cannot hand a skill over starts the
 * ferret without its tool skills and says so once, in words that carry no path or value.
 */
export function toolLaunchSource(deps: ToolLaunchDeps): LaunchPartSource {
  return {
    parts: async spec => {
      try {
        return await toolSkillParts(spec.harness, await deps.toolsFor(spec.folder), deps.tree);
      } catch (error) {
        deps.warn(
          `Tools: ferret ${spec.ferret} started without its tool skills (${error instanceof Error ? error.message : String(error)})`,
        );
        return [];
      }
    },
  };
}
