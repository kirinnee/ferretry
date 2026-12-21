import { z } from 'zod';

export const RevealAccountFieldSchema = z.union([
  z.enum(['password', 'note', 'recovery-codes', 'totp-code-now']),
  z.string().regex(/^extra:[A-Za-z0-9_-]{1,64}$/u),
]);
export const RevealAccountRequestSchema = z.strictObject({ field: RevealAccountFieldSchema });
export const RevealedAccountValueSchema = z.strictObject({ value: z.string() });
