/**
 * A runtime's profile instructions, handed to every launch as `instruction` parts.
 *
 * The person's own guidance lives in `config/instructions/<name>.yaml` items that a profile's `contents:` names. The wrapper
 * home that a profile is applied to held it, and a ferret does not launch from that home: it launches from its OWN home
 * (`agent-homes/<ferret>`), written by its harness from Ferrets' sections and the launch parts. Before this source, nothing
 * made a part from a profile, so no ferret held a word of its person's rules.
 *
 * WHAT A LAUNCH GETS (`docs/launch-settings.md`, "Profile instructions"):
 * - read at EVERY launch (start, resume, Restart CLI, a runtime switch, a helper) from the runtime the launch names, live: no
 *   stored list, so an edit reaches the next launch and a running ferret needs one Restart CLI;
 * - one part per item, in the profile's order (a profile inside a profile expanded where it stands, an item named twice
 *   once), the text as written (a `${secret:NAME}` in it is not resolved, and never read);
 * - a generic item goes to every harness, an item written for one harness only to that harness;
 * - one copy of a text two items hold;
 * - the built-in `ferretry-work-alone` text when no item of that name was written (the same rule the wrapper home follows);
 * - an item that cannot be read leaves the ferret STARTED, and its home says in words which rules are missing, so the
 *   ferret tells the person; the kernel keeps an item's last good version in effect, so "cannot be read" is "never existed
 *   or never parsed", not "has just been edited badly".
 *
 * The parts stand last among the launch's instructions: the contribution carries order 90 (the default is 50), so the
 * person's own words come after Ferretry's and every plugin's.
 */
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { InstructionsFile, RuntimeId, RuntimeLayers } from '../../contract/index.ts';
import { AUTONOMOUS_INSTRUCTIONS, AUTONOMOUS_INSTRUCTIONS_NAME } from './account/builtin-autonomous.ts';
import { kindOrUndefined } from './harness-kind.ts';

export interface ProfileInstructionsDeps {
  /** What the runtime's profile stack names; rejects when the stack cannot be resolved. `undefined`: no such runtime. */
  layers(runtime: RuntimeId): Promise<RuntimeLayers | undefined>;
  /**
   * The runtime's current name when a launch still names a FORMER one (a rename that was cut off before it reached the ferret's
   * record), the same lookup admission and the launch gate use. Absent or `undefined`: no other name.
   */
  currentName?(runtime: string): Promise<string | undefined>;
  /** `config/instructions/*.yaml` as in effect right now (last good version of a broken file). */
  items(): ReadonlyMap<string, InstructionsFile>;
  /** A line for the daemon's log: names and counts only. */
  warn(sentence: string): void;
}

/** The id of the part an item becomes: what the launch record names it by. */
export const profileInstructionId = (item: string): string => `profile-${item}`;

/** The id of the part that says rules are missing. */
// A colon cannot be in an item's name, so no item's own part can ever share this id.
export const MISSING_RULES_ID = 'profile:rules-missing';

const missingText = (profile: string, names: readonly string[], stackBroken: boolean): string =>
  [
    '## The rules of your profile are missing',
    '',
    stackBroken
      ? `Ferretry could not read the profile of runtime ${profile}, so none of the rules it names reached this conversation.`
      : `Ferretry could not read ${names.map(name => `instructions/${name}`).join(', ')} from profile ${profile}, so those rules are not in this conversation.`,
    'Tell the person at your first reply. They fix the profile in Runtimes, then press Restart CLI.',
  ].join('\n');

export function profileInstructionParts(deps: ProfileInstructionsDeps): LaunchPartSource {
  return {
    parts: async (spec): Promise<readonly LaunchPart[]> => {
      if (spec.runtime === undefined) return [];
      const harness = kindOrUndefined(spec.harness);
      let layers: RuntimeLayers | undefined;
      try {
        layers = await deps.layers(spec.runtime as RuntimeId);
      } catch {
        deps.warn(
          `runtime ${spec.runtime}: its profile could not be resolved, so its instructions were left out of a launch`,
        );
        return [{ kind: 'instruction', id: MISSING_RULES_ID, text: missingText(spec.runtime, [], true) }];
      }
      if (layers === undefined) {
        const current = await deps.currentName?.(spec.runtime).catch(() => undefined);
        if (current !== undefined && current !== spec.runtime) {
          try {
            layers = await deps.layers(current as RuntimeId);
          } catch {
            deps.warn(
              `runtime ${current}: its profile could not be resolved, so its instructions were left out of a launch`,
            );
            return [{ kind: 'instruction', id: MISSING_RULES_ID, text: missingText(current, [], true) }];
          }
        }
      }
      if (layers === undefined) return [];
      const found = deps.items();
      const chosen: { readonly name: string; readonly text: string }[] = [];
      const missing: string[] = [];
      for (const name of layers.instructions ?? []) {
        const item = found.get(name);
        const text = item?.text ?? (name === AUTONOMOUS_INSTRUCTIONS_NAME ? AUTONOMOUS_INSTRUCTIONS : undefined);
        if (text === undefined) {
          missing.push(name);
          continue;
        }
        // An item written for one harness stays with it; a generic one goes to every harness.
        if (item?.harness !== undefined) {
          const owner = kindOrUndefined(item.harness);
          if (owner === undefined || owner !== harness) continue;
        }
        const body = text.trim();
        if (body === '') continue;
        // One copy of a text that two items hold: the later item keeps it, so the person's newer position wins.
        const same = chosen.findIndex(entry => entry.text === body);
        if (same !== -1) chosen.splice(same, 1);
        chosen.push({ name, text: body });
      }
      if (missing.length > 0)
        deps.warn(
          `runtime ${spec.runtime}: ${String(missing.length)} instruction item(s) of its profile could not be read`,
        );
      return [
        ...chosen.map(entry => ({
          kind: 'instruction' as const,
          id: profileInstructionId(entry.name),
          text: entry.text,
        })),
        ...(missing.length === 0
          ? []
          : [
              { kind: 'instruction' as const, id: MISSING_RULES_ID, text: missingText(layers.profile, missing, false) },
            ]),
      ];
    },
  };
}
