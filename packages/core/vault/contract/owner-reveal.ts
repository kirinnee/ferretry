import { z } from 'zod';
import { SecretNameSchema } from './secrets.ts';
import { SecretTargetSchema } from './secret-scopes.ts';

/** The explicit owner-device exception; ordinary Vault APIs never answer values. */
export const RevealSecretRequestSchema = z.strictObject({ name: SecretNameSchema, scope: SecretTargetSchema });
export const RevealedSecretValueSchema = z.strictObject({ value: z.string() });
