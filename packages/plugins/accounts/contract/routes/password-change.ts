import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { PasswordChangeIdSchema } from '../wire.ts';
import { AccountIdSchema } from './account-ids.ts';
import { AccountRefSchema } from './accounts.ts';
import { InstantSchema } from './foreign.ts';
import { ChangeUrlSchema } from './password-history.ts';

/**
 * CHANGE A PASSWORD, as the Requests modal and the ferret's tool read it (W4-1b; https://ferretry-secrets.pages.dev/accounts/
 * "Generator and change password", grant.mdx "What you still approve"). Pure schemas; every word is a fact the daemon holds.
 *
 * - ONE YES PER CHANGE, never a standing rule and never "Use automatically": the owner answers one request that names the
 *   account, the site and who asked. A ferret can only ASK (`change_password` raises that request and nothing else).
 * - NO VALUE ANYWHERE: the old, the new and the pending password never appear in a card, a route answer, a tool result or the log.
 */

export type PasswordChangeId = z.infer<typeof PasswordChangeIdSchema>;

const FerretIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);

/** Who asked: a ferret, or the owner at a terminal (`fy account password change`). */
export const ChangeAskedBySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ferret'), ferret: FerretIdSchema }),
  z.strictObject({ kind: z.literal('owner') }),
]);
export type ChangeAskedBy = z.infer<typeof ChangeAskedBySchema>;

/** One open change request, as the Requests modal draws it. */
export const PasswordChangeCardSchema = z.strictObject({
  id: PasswordChangeIdSchema,
  /** The ask (`A3`) the request was raised as: what a notification tap names. */
  ask: AskIdSchema,
  account: AccountRefSchema,
  /** The site the password is changed on (a host, exactly). */
  host: z.string().min(1).max(253),
  askedBy: ChangeAskedBySchema,
  raisedAt: InstantSchema,
});
export type PasswordChangeCard = z.infer<typeof PasswordChangeCardSchema>;

/** `GET /v1/password-changes`: the open requests, and the accounts whose change is running now (no card: the owner already said yes). */
export const PasswordChangeListSchema = z.strictObject({
  cards: z.array(PasswordChangeCardSchema).max(50).readonly(),
  running: z.array(AccountIdSchema).max(50).readonly(),
});
export type PasswordChangeList = z.infer<typeof PasswordChangeListSchema>;

/** The owner's ONE answer: change it, or not. */
export const PASSWORD_CHANGE_CHOICES = ['yes', 'no'] as const;
export const AnswerPasswordChangeRequestSchema = z.strictObject({ choice: z.enum(PASSWORD_CHANGE_CHOICES) });

export const PasswordChangeAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('answered'), choice: z.enum(PASSWORD_CHANGE_CHOICES) }),
  /** There is no such request now (it settled, the asker ended, or the machine restarted). */
  z.strictObject({ kind: z.literal('no-request') }),
]);
export type PasswordChangeAnswer = z.infer<typeof PasswordChangeAnswerSchema>;

/** `POST /v1/accounts/:id/password/change`: the owner asks for a change (their call IS the yes). `host` names the site when the account has several. */
export const RaisePasswordChangeRequestSchema = z.strictObject({
  host: z.string().min(1).max(253).optional(),
  /** The ferret whose browser session the machine's window belongs to (the window opens in that ferret's home profile). */
  ferret: FerretIdSchema,
});
export type RaisePasswordChangeRequest = z.infer<typeof RaisePasswordChangeRequestSchema>;

/**
 * What a ferret's `change_password` or an owner's ask gets back: the request to wait for, or how an earlier one ended. Never a value.
 * `changed`: the new password is the account's current one (a fresh sign-in with it worked). `stopped`: it is not, and `why` is a
 * fixed sentence; the old password is still the current one.
 */
export const PasswordChangeResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('waiting'), request: AskIdSchema }),
  /** The owner asked (their request IS the yes): the change is running; watch the account for `changed` or a stop. */
  z.strictObject({ status: z.literal('started'), account: AccountRefSchema, host: z.string().min(1).max(253) }),
  z.strictObject({ status: z.literal('changed'), account: AccountRefSchema, host: z.string().min(1).max(253) }),
  z.strictObject({ status: z.literal('stopped'), why: z.string().min(1).max(600) }),
]);
export type PasswordChangeResult = z.infer<typeof PasswordChangeResultSchema>;

/** `PUT /v1/accounts/:id/change-url`: where the site's change page is, or `null` to forget it. */
export const SetChangeUrlRequestSchema = z.strictObject({ changeUrl: ChangeUrlSchema.nullable() });
export type SetChangeUrlRequest = z.infer<typeof SetChangeUrlRequestSchema>;

/** What `POST …/password/pending/promote|discard` says: whether there was a pending password to act on. */
export const PendingActedSchema = z.strictObject({ acted: z.boolean() });
