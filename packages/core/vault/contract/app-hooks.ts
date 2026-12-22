import { z } from 'zod';
import { CloneAccountIdSchema, MAX_CLONE_ACCOUNTS } from './secret-wire.ts';

/**
 * `vault.copy-accounts`: THE ACCOUNT ROWS THE "COPY TO ANOTHER MACHINE" PANEL LISTS (§5.2; `useAppHook`, a provider's
 * `shell.hooks`). The panel is Vault's: it owns the three copy routes. The accounts are Accounts' (and Git accounts' beside
 * them on the same screen), and the Vault never imports Accounts. So the Vault OFFERS the hook below and Accounts PROVIDES
 * it, over its own client on that machine. The name and the shape are the whole agreement.
 *
 * FAIL CLOSED. With no provider (Accounts off, not allowed on that machine, or two plugins giving the name) the panel does
 * not draw an Accounts part at all, and the secrets still copy. A provider that answers rows that do not have the shape
 * ({@link CopyAccountRowsSchema}) is no provider either: the panel says the accounts could not be listed.
 *
 * THE ROWS ARE NAMES AND FACTS, NEVER A VALUE: a handle, a title a person reads, whether Ferretry makes the account's 2FA
 * codes (a seed exists), and, for an account a copy never carries, why.
 */
export const VAULT_COPY_ACCOUNTS_HOOK = 'vault.copy-accounts' as const;

/** Why an account is listed and not tickable: a private key never leaves its machine, and a Git account is connected again. */
export const COPY_ACCOUNT_BLOCKS = ['ssh-key', 'git-account'] as const;
export type CopyAccountBlock = (typeof COPY_ACCOUNT_BLOCKS)[number];

/** The longest title a row may carry. */
export const COPY_ACCOUNT_TITLE_MAX = 200;
const TitleSchema = z.string().min(1).max(COPY_ACCOUNT_TITLE_MAX);

/**
 * One account row. A row a copy may carry is named by its HANDLE (the wire's own `CloneAccountIdSchema`); a blocked row
 * (an SSH key account, a Git account) is shown by its own id and title and can never be named in a request.
 */
export const CopyAccountRowSchema = z
  .strictObject({
    id: z.string().min(1).max(100),
    title: TitleSchema,
    /** Ferretry makes this account's 2FA codes here, so it holds a seed. Only a ticked, copyable account's seed can travel. */
    seed: z.boolean(),
    blocked: z.enum(COPY_ACCOUNT_BLOCKS).optional(),
  })
  .refine(
    row => row.blocked !== undefined || CloneAccountIdSchema.safeParse(row.id).success,
    'a copyable account is named by its handle',
  );
export type CopyAccountRow = z.infer<typeof CopyAccountRowSchema>;

/** Every row, each handle once. */
export const CopyAccountRowsSchema = z
  .array(CopyAccountRowSchema)
  .max(MAX_CLONE_ACCOUNTS * 2)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, 'each account is listed once')
  .readonly();

/**
 * READS WHAT A PROVIDER GAVE, SHORTENING A TITLE THAT IS TOO LONG instead of refusing the whole list: one account whose label and
 * username together run past the limit must not hide every other account. A title is cut to the limit with an ellipsis; the row
 * stays. Everything else still has to have the shape.
 */
export function parseCopyAccountRows(rows: unknown): ReturnType<typeof CopyAccountRowsSchema.safeParse> {
  const shortened = Array.isArray(rows)
    ? rows.map((row: unknown) => {
        const title = (row as { title?: unknown } | null)?.title;
        return typeof title === 'string' && title.length > COPY_ACCOUNT_TITLE_MAX
          ? { ...(row as object), title: `${title.slice(0, COPY_ACCOUNT_TITLE_MAX - 1)}…` }
          : row;
      })
    : rows;
  return CopyAccountRowsSchema.safeParse(shortened);
}

/**
 * What the provider gives: a read of this machine's accounts, answered fresh on every call. `pressed`: the person pressed for
 * this read (after a passkey prompt they cancelled), so it may ask again; otherwise it asks nothing and a refusal is the answer.
 */
export interface VaultCopyAccounts {
  readonly list: (read?: { readonly pressed?: boolean }) => Promise<unknown>;
}

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isVaultCopyAccounts = (value: unknown): value is VaultCopyAccounts =>
  typeof value === 'object' && value !== null && typeof (value as { list?: unknown }).list === 'function';

/** THE DECLARATION: every app hook Vault offers, with the narrowing that says a provided value has its shape. */
export const VAULT_APP_HOOKS = { [VAULT_COPY_ACCOUNTS_HOOK]: isVaultCopyAccounts } as const;
