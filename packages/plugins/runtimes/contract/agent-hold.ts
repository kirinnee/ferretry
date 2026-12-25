/**
 * What an AGENT's write of a profile or a runtime is held for (the kernel's `heldForAgents`: asked of an agent's write, of a text
 * that reached the disk unacknowledged and of a plugin's write by a caller not proved to be a person; the owner's own ways in
 * are never held). They decide which of the other files a ferret runs with, so they wait like those.
 *
 * - `config/profiles/<name>.yaml`: any change of its layers, one pulled in, one taken out (it can be a guard: a hook, a deny
 *   rule) and another order (a later layer wins). A layer of model sets is a list of models and `compactAt` a number: those pass.
 * - `config/runtimes/<name>.yaml`: every key but the short list here. Switching a runtime OFF waits as switching it on does: with
 *   the default off, a start can fall to another login. So does deleting it.
 * - `config/instructions/<name>.yaml`: the text by its changed lines, and every other key but the description. The file's own rule
 *   (`instructionsItemHeld`) holds the change; this one puts what changed on the card.
 * - `config/runtimes.yaml` (the default runtime) is NOT held: a ferret may already start any runtime in effect by its name, and
 *   the default can only name one that is in effect (`runtimes-model.ts`; one an agent adds or switches on waits, so it is not).
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { InstructionsFile, ProfileFile, RuntimeFile } from './config.ts';

/** A profile without the parts that only choose among models or say when its memory is made shorter; every other key waits, a new one too. */
const waitingPart = (file: ProfileFile | undefined): Readonly<Record<string, unknown>> | undefined => {
  if (file === undefined) return undefined;
  const { contents, compactAt: _, ...others } = file;
  const layers = contents.filter(layer => !layer.startsWith('modelSets/'));
  return { ...(layers.length === 0 ? {} : { contents: layers }), ...others };
};

export const profileFileAgentHeld = (
  before: ProfileFile | undefined,
  after: ProfileFile | undefined,
): readonly HeldWords[] => heldUnlessHarmless('profile', waitingPart(before), waitingPart(after));

/** The keys of a runtime an agent may change, each with the one line why. A key with no line here waits. */
const HARMLESS_RUNTIME: ReadonlyMap<string, string> = new Map([
  ['label', 'the name shown'],
  ['compactAt', 'when its memory is made shorter; the same login, the same permissions'],
]);

export const runtimeFileAgentHeld = (
  before: RuntimeFile | undefined,
  after: RuntimeFile | undefined,
): readonly HeldWords[] => heldUnlessHarmless('runtime', before, after, key => HARMLESS_RUNTIME.has(key));

const INSTRUCTION_TEXTS: ReadonlySet<string> = new Set(['text']);
export const instructionsItemAgentHeld = (
  before: InstructionsFile | undefined,
  after: InstructionsFile | undefined,
): readonly HeldWords[] =>
  heldUnlessHarmless('instructions file', before, after, key => key === 'description', INSTRUCTION_TEXTS);
