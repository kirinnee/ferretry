/**
 * What an AGENT's write of a profile or a runtime is held for (the kernel's `heldForAgents`: asked only of an agent's write,
 * an unacknowledged text and a plugin write by a caller not proved to be a person; the owner's own ways in are never held).
 *
 * - `config/profiles/<name>.yaml`: any change to the layers that carry authority (`instructions`, `mcp`, `skills`,
 *   `settings`, `hooks`, or a base `profile`): one newly pulled in, and one taken out, which can be a guard gone (a deny
 *   rule, a hook). A layer of model sets, `compactAt` and the clone mark are harmless. Deleting a profile that held such a
 *   layer is a change of them.
 * - `config/runtimes/<name>.yaml`: a new runtime, a changed `login`, `profile`, `harness` or `shell`, and its deletion.
 *   `label`, `disabled`, `compactAt`, `channel` and the mark of who named it are harmless. A runtime points at a login and a
 *   profile, so pointing it elsewhere is pointing it at other programs and another key.
 * - `config/runtimes.yaml` (the default runtime) is NOT held, and this is why: a ferret may already start any existing,
 *   switched-on runtime by name, so naming one as the default gives it nothing new, and "use X by default" is what the owner
 *   says in a sentence. The default can only name a runtime that EXISTS in effect (`runtimes-model.ts`: a saved name with no
 *   runtime in effect reads as unset; a runtime an agent adds, or one switched on again, waits and so is not in effect), and a
 *   switched-off runtime does not start. So the default never reaches a runtime nobody approved.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std/held-words';
import type { ProfileFile, RuntimeFile } from './config.ts';

/** The layer kinds that carry authority; `modelSets` is only a list of models. */
const GUARDED_LAYER = /^(?:instructions|mcp|skills|settings|hooks|profile)\//u;

const guarded = (file: ProfileFile | undefined): readonly string[] =>
  (file?.contents ?? []).filter(layer => GUARDED_LAYER.test(layer));

/** The words for a profile edit; empty when the guarded layers are exactly as they were. */
export const profileFileAgentHeld = (before: ProfileFile | undefined, after: ProfileFile | undefined): readonly HeldWords[] => {
  const was = guarded(before);
  const now = guarded(after);
  if (JSON.stringify(was) === JSON.stringify(now)) return [];
  const added = now.filter(layer => !was.includes(layer));
  const taken = was.filter(layer => !now.includes(layer));
  const parts = [
    ...(added.length === 0 ? [] : [`now stacks ${added.join(', ')}`]),
    ...(taken.length === 0 ? [] : [`no longer stacks ${taken.join(', ')} (a guard may go with it)`]),
    ...(added.length === 0 && taken.length === 0 ? ['stacks its layers in another order'] : []),
  ];
  const lead = before === undefined ? 'a new' : after === undefined ? 'a deleted' : 'a changed';
  return [{ words: `${lead} profile ${parts.join(' and ')}`, plain: `${lead} profile changes which instructions, hooks, settings, servers or skills a ferret runs with` }];
};

/**
 * The keys of a runtime an agent may change, each with the one line why. `disabled` is harmless only SWITCHING OFF (or changing
 * why): switching a runtime ON that somebody switched off waits, because it was switched off on purpose. A key with no line waits.
 */
const HARMLESS_RUNTIME: ReadonlyMap<string, string> = new Map([
  ['label', 'the name shown'],
  ['compactAt', 'when its memory is compacted; the same login, the same permissions'],
  ['channel', 'how messages reach it (typed or protocol); the same login, the same permissions'],
  ['disabled', 'switching OFF only (enabling waits)'],
]);

/** The words for a runtime edit; empty when only a harmless key changed. */
export const runtimeFileAgentHeld = (before: RuntimeFile | undefined, after: RuntimeFile | undefined): readonly HeldWords[] =>
  after === undefined
    ? before === undefined
      ? []
      : [{ words: 'a runtime is deleted', plain: 'a runtime is deleted' }]
    : heldUnlessHarmless(
        'runtime',
        before,
        after,
        // `disabled` set (off) is harmless; `disabled` taken away (ON) waits.
        (key, was, now) => HARMLESS_RUNTIME.has(key) && (key !== 'disabled' || now !== undefined || was === undefined),
      );
