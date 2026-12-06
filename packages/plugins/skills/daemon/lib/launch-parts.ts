import type { SharedTree } from '@ferretry/kernel/contract';
import { LaunchRefusal, type LaunchPart } from '@ferretry/core-ferrets/contract';
import type { SkillsHarnessKey, SkillsItem } from '../../contract/index.ts';

/** The shared folder of a skill named by an item, minted for this launch; `undefined` when the store does not hold it. */
export type SkillTreeResolver = (name: string) => Promise<SharedTree | undefined>;

/**
 * The `launch.parts` a launch gets from `config/skills/*.yaml` (§4.9): one `skill` part per folder an item names, for
 * the harnesses the item allows (all of them when it names none), and only for an item the launching runtime's profile
 * stack selects (`selected`, the item names `RuntimesApi.layers(runtime).skills` gives): an item no profile of this
 * runtime names is not handed to it. Inert: a part is a name and a shared folder, and the harness that receives it
 * decides nothing about where it came from. A folder the store does not hold contributes nothing (the item names it
 * before it is installed).
 */
export async function skillParts(
  items: ReadonlyMap<string, SkillsItem>,
  harness: SkillsHarnessKey,
  resolve: SkillTreeResolver,
  selected: ReadonlySet<string>,
): Promise<readonly LaunchPart[]> {
  const parts: LaunchPart[] = [];
  const seen = new Set<string>();
  for (const [name, item] of [...items].sort(([left], [right]) => left.localeCompare(right))) {
    if (!selected.has(name)) continue;
    if (item.harness !== undefined && item.harness !== harness) continue;
    for (const name of item.items) {
      if (seen.has(name)) continue;
      const tree = await resolve(name);
      if (tree === undefined) continue;
      seen.add(name);
      parts.push({ kind: 'skill', name, tree });
    }
  }
  return parts;
}

/** What `RuntimesApi.layers` answers, as far as a launch reads it. */
export type RuntimeSkillLayers = (runtime: string) => Promise<{ readonly skills: readonly string[] } | undefined>;

/**
 * The skill items a launching runtime's profile stack selects. Runtimes off (`layers` absent) or a runtime it does not
 * know selects none. A stack Runtimes cannot read (a missing profile or base, a loop) REFUSES the launch with Runtimes'
 * sentence: a ferret started with an empty skills folder in silence reads exactly like one whose profile names no skill.
 */
export async function launchSelection(
  layers: RuntimeSkillLayers | undefined,
  runtime: string,
): Promise<ReadonlySet<string>> {
  if (layers === undefined) return new Set();
  try {
    return new Set((await layers(runtime))?.skills ?? []);
  } catch (error) {
    throw new LaunchRefusal(
      `the ferret was not started: the skills runtime ${runtime} selects could not be read (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}
