import { isAbsolute } from 'node:path';
import { z } from 'zod';

const RootsSchema = z.array(z.string().min(1).max(4096)).max(64);

/**
 * The harness homes the daemon named to the Tail host (a JSON list of absolute folders). Anything else, a list that does not
 * parse included, names none: the host then reads no transcript at all rather than guessing where one may live.
 */
export function transcriptRootsOf(raw: string | undefined): readonly string[] {
  try {
    const parsed = RootsSchema.safeParse(JSON.parse(raw ?? '[]'));
    return parsed.success ? parsed.data.filter(root => isAbsolute(root)) : [];
  } catch {
    return [];
  }
}
