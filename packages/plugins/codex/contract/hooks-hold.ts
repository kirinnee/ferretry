/**
 * The words an AGENT's write of `config/codex/hooks/<name>.yaml` is held with (the kernel's `heldForAgents`): every hook that came,
 * changed or went, whole, as it stands in the file. `hooksItemHeld` holds the change as before; this puts the commands on the card.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { HooksItem } from './wire.ts';

export const hooksItemAgentHeld = (before: HooksItem | undefined, after: HooksItem | undefined): readonly HeldWords[] =>
  heldUnlessHarmless('Codex hooks file', before, after, key => key === 'description');
