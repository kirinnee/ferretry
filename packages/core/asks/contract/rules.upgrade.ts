/**
 * Format 1 to 2 of a ferret's rules file (`state/asks/rules/<ferret>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ last: z.number().int().nonnegative(), rules: z.array(z.unknown()) });

/**
 * Format 1 to 2: a ferret may keep up to 200 rules in force (it kept 20), each up to 2,000 characters (it was 240). Both only widen what is
 * allowed, so a format 1 body is already a valid format 2 body: the step checks what it reads and hands it on. An older program refuses a
 * format 2 file as a newer Ferretry's and leaves it as it was.
 */
export const widenRuleLimits = (old: unknown): unknown => FormatOne.parse(old);
