/**
 * Format 1 to 2 of what a launch loaded (`launch-record.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ at: z.string(), entries: z.array(z.unknown()) });

/** Format 2 only adds fingerprints and what the ferret was told since, so a format 1 body is one already: it is checked and handed on. */
export const widenLaunchRecord = (old: unknown): unknown => FormatOne.parse(old);
