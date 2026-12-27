/**
 * Format 2 to 3 of the watch snapshot (`state/pulls/watch/<project>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatTwo = z.looseObject({ repos: z.array(z.unknown()) });

/**
 * Format 2 to 3: the snapshot may hold up to 1000 repositories (it held 50) and a repository may carry `bytesCut` (the daemon cut its
 * pull requests to fit the size line). Both only widen what is allowed, so a format 2 body is already a valid format 3 body: the step
 * checks what it reads and hands it on. An older program refuses a format 3 file as a newer Ferretry's and leaves it as it was.
 */
export const widenWatchLimits = (old: unknown): unknown => FormatTwo.parse(old);
