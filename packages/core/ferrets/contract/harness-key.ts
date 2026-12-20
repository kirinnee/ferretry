import { KEBAB_NAME } from '@ferretry/std';
import { z } from 'zod';

/** Built-in providers retain the existing plugin-id grammar. */
export const HarnessPluginKeySchema = z
  .string()
  .regex(KEBAB_NAME, 'a harness key is lowercase letters, digits and -')
  .max(40);
/** Only ACP's approved-entry directory supplies this family; it never shadows a built-in harness. */
export const AcpHarnessKeySchema = z
  .string()
  .startsWith('acp:')
  .refine(value => HarnessPluginKeySchema.safeParse(value.slice(4)).success, 'an ACP harness key is acp:<entry-id>');
export const HarnessKeySchema = z.union([HarnessPluginKeySchema, AcpHarnessKeySchema]);
