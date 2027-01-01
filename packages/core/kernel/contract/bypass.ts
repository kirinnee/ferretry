/**
 * THE WAY PAST A NO (docs/bypass.md): what a ferret sends to ask the owner for a call Ferretry refused it. The `fy` command reads this file by its own
 * door (`@ferretry/kernel/contract/bypass`): it stands in no index a page reads, so a change here closes no open page.
 */
import { z } from 'zod';

/** What the raise key of such a Request starts with. */
export const BYPASS_KEY_PREFIX = 'bypass:';

/** The end of the id of a letter that carries what a command printed: set by the writer, never read out of the words. */
export const PRINTED_LETTER = ':printed';
/** Whether the send of this id is such a letter: Asks sends what the kernel tells under `tell:kernel:`, and a second try of it adds `~2`. */
export const carriesPrinted = (sendId: string): boolean =>
  /^tell:kernel:kernel\.bypass:.+:printed(?:~\d+)?$/u.test(sendId);

export const BypassAskBodySchema = z.strictObject({
  /** The code of the refusal; left out, the last call that was refused. */
  code: z
    .string()
    .regex(/^[a-z0-9]{6}$/u, 'the code stands in the refusal')
    .optional(),
  /** One sentence for the person who decides. */
  why: z.string().min(1).max(2000),
});

export const BypassAskAnswerSchema = z.looseObject({ told: z.string() });
