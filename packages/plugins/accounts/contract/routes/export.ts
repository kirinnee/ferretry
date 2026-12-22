import { z } from 'zod';
import { AccountIdSchema } from './account-ids.ts';
import { MAX_LOGIN_ENTRIES } from './login-entries.ts';

/** Exact export selection: canonical ids, independent seed/recovery opt-ins, no value or digest on the wire. */
export const ExportAccountsRequestSchema = z
  .strictObject({
    accounts: z
      .array(AccountIdSchema)
      .min(1)
      .max(MAX_LOGIN_ENTRIES)
      .refine(ids => new Set(ids).size === ids.length, 'pick each account once'),
    seeds: z.boolean().default(false),
    recoveryCodes: z.boolean().default(false),
  })
  .transform(selection => ({ ...selection, accounts: selection.accounts.toSorted() }));
export type ExportAccountsSelection = z.output<typeof ExportAccountsRequestSchema>;
