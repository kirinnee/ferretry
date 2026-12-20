import { z } from 'zod';
import { type EngineMethod, fail, type RawHandler } from '../../../bus/index.ts';
import { type BusPayload, REDACTION_MASK_LIMITS } from '../../../contract/bus/index.ts';
import type { Redaction } from '../../../contract/bound.ts';

const requestSchema = z.object({
  ferret: z.string().min(1).max(64),
  texts: z.array(z.string()).max(REDACTION_MASK_LIMITS.texts),
});

/**
 * What the engine knows of `redaction.mask`. NEVER REPLAYED: a completed answer repeated for the same id would hand back the
 * masks of the moment it was first made, and a secret added since would then go unmasked. A repeat that arrives while the first is
 * still being answered still shares that one answer.
 */
export const MASK_METHOD: EngineMethod = { effect: 'none', replay: false };

/** The shortest start of a secret a matcher cannot see: this many trailing characters of a text are always held back (docs: a prefix under 12 is not found). */
const ALWAYS_HELD = 11;

/**
 * THE DAEMON MASKS FOR A PROCESS THAT MUST NEVER HOLD A SECRET IN THE CLEAR (`redaction.mask`): every text with each known
 * secret replaced by its marker, and the same text with its last characters (those that could still begin a longer secret)
 * held back, for a partial that is still being written. It keeps no copy and logs nothing of the texts. An unreadable
 * request, one over the limits, a redaction that is unavailable, or a text the redaction refuses (too long to mask) is an
 * ANSWER THAT SAYS NO, never a reply with an unmasked text in it: the caller then logs nothing.
 *
 * GAP: the scope is the daemon's whole redaction, not the named ferret's own (the vault scope seam is not on this base);
 * `ferret` is checked and carried so the narrower scope is one line here once it lands. A wider set masks MORE, never less.
 */
export function maskHandler(redaction: Pick<Redaction, 'read'>): RawHandler {
  return async body => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return { ok: false, error: refusal('bad-request') };
    const { texts } = parsed.data;
    let bytes = 0;
    for (const text of texts) bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > REDACTION_MASK_LIMITS.bytes) return fail('too-large');
    try {
      const answer = await redaction.read(async scope => {
        const masked: string[] = [];
        const partial: string[] = [];
        for (const text of texts) {
          const whole = scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);
          masked.push(whole);
          partial.push(visiblePartial(text, whole, scope.heldBack?.(text)));
        }
        return { masked, partial } satisfies BusPayload;
      });
      return { ok: true, value: answer };
    } catch {
      return fail('failed');
    }
  };
}

/**
 * The part of a text that may be shown while it is still being written: the MASKED whole text without the masked image of its
 * last `held` original characters. If a secret reaches into that tail, the tail no longer looks the same after masking, so the
 * whole partial is held (`''`): a match that crosses the cutoff is held whole, as the tail's own rule says.
 */
function visiblePartial(text: string, whole: string, heldBack: number | undefined): string {
  const held = Math.min(text.length, Math.max(heldBack ?? text.length, ALWAYS_HELD));
  const tail = text.slice(text.length - held);
  return whole.endsWith(tail) ? whole.slice(0, whole.length - held) : '';
}

const refusal = (reason: string) =>
  ({
    code: 'refused' as const,
    reason,
    sentence: 'The daemon could not read this request.',
  }) as const;
