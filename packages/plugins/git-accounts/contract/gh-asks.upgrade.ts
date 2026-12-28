/**
 * Format 1 to 2 of a ferret's GitHub questions (`gh-asks/<hash>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ asks: z.array(z.unknown()) });

/** Format 2 only adds what a question with the long buttons keeps, so a format 1 body is one already: it is checked and handed on. */
export const widenGhAsks = (old: unknown): unknown => FormatOne.parse(old);
