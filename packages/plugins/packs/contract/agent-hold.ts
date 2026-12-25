/**
 * What an AGENT's write of `config/packs.yaml` is held for (the kernel's `heldForAgents`): the routing prompt, by its changed lines, and
 * any key not named here. The prompt goes into the instructions of every ferret that hands out work, so a change of it is what
 * `instructions/` is held for. The other sections are judged by the file's own `packsLoosens`: tightening them passes.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { PacksFile } from './wire.ts';

const JUDGED_BY_LOOSENS: ReadonlySet<string> = new Set(['enabled', 'decision', 'limits', 'probe', 'jev']);
const TEXTS: ReadonlySet<string> = new Set(['routing.prompt']);

export const packsFileAgentHeld = (before: PacksFile | undefined, after: PacksFile | undefined): readonly HeldWords[] =>
  heldUnlessHarmless('Pack settings file', before, after, key => JUDGED_BY_LOOSENS.has(key), TEXTS);
