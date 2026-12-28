/**
 * Format 1 to 2 of the registry (`state/projects/projects.json`): nothing in the body changed shape. A project may now hold
 * 500 repositories (it was 50), and an older build refuses a list with more than 50 in one project. The bump is for the update's
 * own look: it compares the FORMAT of each stored file, so 500 rows inside format 1 would not be seen, and an update cut off after
 * the swap could put the old programs back over a list they refuse. Every format 1 body is already a valid format 2 body, so
 * the step only checks what it reads and hands it on. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ projects: z.array(z.unknown()) });

export const widenedLimits = (old: unknown): unknown => FormatOne.parse(old);
