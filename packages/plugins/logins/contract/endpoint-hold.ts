/**
 * What an AGENT's write of `config/endpoints/<id>.yaml` is held for (the kernel's `heldForAgents`): EVERY change. An endpoint is the
 * preset a NEW login takes its address from, so whoever writes it decides where that login's key is sent; the text beside it (the
 * label, the summary, the page) is what the owner chooses it by. The owner's own ways in are not held.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { EndpointFile } from './wire.ts';

export const endpointFileAgentHeld = (
  before: EndpointFile | undefined,
  after: EndpointFile | undefined,
): readonly HeldWords[] => heldUnlessHarmless('endpoint', before, after);
