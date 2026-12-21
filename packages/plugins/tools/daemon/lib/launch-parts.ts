import { isRecordedHarnessKey, type LaunchPart, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { SharedTree } from '@ferretry/kernel/contract';
import { type ToolWrapper, wrapperInstruction } from './shims.ts';

const PLUGIN = 'tools';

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

/**
 * The wrappers' parts: their folder first on the pane's `PATH`, and one sentence saying what they are. NEVER a secret: the pane
 * gets a folder of small files that call `fy tool run`, and the daemon alone starts the tool with the values.
 */
export function toolWrapperParts(folder: string, wrappers: readonly ToolWrapper[]): readonly LaunchPart[] {
  if (wrappers.length === 0) return [];
  return [
    { kind: 'pane-env', plugin: PLUGIN, env: {}, pathPrepend: [folder] },
    { kind: 'instruction', id: 'tools-wrappers', text: wrapperInstruction(wrappers) },
  ];
}

export interface ToolLaunchDeps {
  /** The tools a ferret working in this folder starts with (its project's installs). */
  readonly toolsFor: (folder: string) => Promise<readonly string[]>;
  readonly tree: (tool: string, folder: string) => Promise<SharedTree | undefined>;
  /** The wrappers for this folder's project, or `undefined` when it is in none. */
  readonly wrappersFor: (
    folder: string,
  ) => Promise<{ readonly project: string; readonly wrappers: readonly ToolWrapper[] } | undefined>;
  /** Writes exactly these wrappers into the project's folder and answers it. */
  readonly publish: (project: string, wrappers: readonly ToolWrapper[]) => Promise<string>;
  readonly warn: (sentence: string) => void;
}

/**
 * The `launch.parts` source: an ADDITION to a launch, never a condition of it. A store that cannot hand a skill over, or a
 * folder that cannot take the wrappers, starts the ferret without them and says so once, in words that carry no path or value.
 */
export function toolLaunchSource(deps: ToolLaunchDeps): LaunchPartSource {
  return {
    parts: async spec => {
      try {
        const skills = await toolSkillParts(spec.harness, await deps.toolsFor(spec.folder), tool =>
          deps.tree(tool, spec.folder),
        );
        const found = await deps.wrappersFor(spec.folder);
        if (found === undefined || found.wrappers.length === 0) return skills;
        return [...skills, ...toolWrapperParts(await deps.publish(found.project, found.wrappers), found.wrappers)];
      } catch (error) {
        deps.warn(
          `Tools: ferret ${spec.ferret} started without its tool skills and wrappers (${error instanceof Error ? error.message : String(error)})`,
        );
        return [];
      }
    },
  };
}
