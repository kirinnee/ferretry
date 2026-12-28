/**
 * Format 1 to 2 of what a Codex ferret was last launched under (`launch-settings/<ferret>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ sections: z.looseObject({}) });

/** Format 2 only adds the login a ferret chose for itself, so a format 1 body is one already: it is checked and handed on. */
export const widenLaunchSettings = (old: unknown): unknown => FormatOne.parse(old);
