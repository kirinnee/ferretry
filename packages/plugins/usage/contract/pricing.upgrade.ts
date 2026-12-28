/**
 * Format 1 to 2 of the owner's rate catalog (`state/usage/pricing.json`): a rate gained the optional `conflict` mark and the maker
 * list gained `google`, `mistral` and `xai`. Everything new is optional or a wider choice, so a format 1 body is already a valid
 * format 2 body: the step only checks what it reads and hands it on. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ catalog: z.unknown(), sources: z.unknown() });

export const widenPricing = (old: unknown): unknown => FormatOne.parse(old);
