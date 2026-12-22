/**
 * The browser's half of the password-change routes, through the plugin client by route key. Every answer is parsed by its schema. The
 * answer is a person route and a choice (or an address), never a value: nothing here can send or receive a password.
 */
import {
  type AccountId,
  type PasswordChangeAnswer,
  PasswordChangeAnswerSchema,
  type PasswordChangeId,
  type PasswordChangeList,
  PasswordChangeListSchema,
  PendingActedSchema,
} from '../../../contract/routes/index.ts';
import { quietInit, type ReadMode } from '../../lib/step-up-refusal.ts';
import type { AccountsClient } from '../../shell.tsx';

/** The change requests waiting for the owner, and the accounts being changed now. */
export async function listPasswordChanges(client: AccountsClient, read: ReadMode = {}): Promise<PasswordChangeList> {
  return PasswordChangeListSchema.parse(await client.call('GET /v1/password-changes', quietInit(read)));
}

/** The owner's ONE yes or no for the request they saw. */
export async function answerPasswordChange(
  client: AccountsClient,
  id: PasswordChangeId,
  choice: 'yes' | 'no',
): Promise<PasswordChangeAnswer> {
  return PasswordChangeAnswerSchema.parse(
    await client.call('POST /v1/password-changes/:id/answer', { params: { id }, body: { choice } }),
  );
}

/** A typed-but-unproven new password becomes the current one, or is forgotten. */
export async function actOnPendingPassword(
  client: AccountsClient,
  id: AccountId,
  act: 'promote' | 'discard',
): Promise<boolean> {
  const route =
    act === 'promote'
      ? 'POST /v1/accounts/:id/password/pending/promote'
      : 'POST /v1/accounts/:id/password/pending/discard';
  return PendingActedSchema.parse(await client.call(route, { params: { id } })).acted;
}

/** Where the site changes a password; `null` forgets it. */
export async function putChangeUrl(client: AccountsClient, id: AccountId, changeUrl: string | null): Promise<void> {
  await client.call('PUT /v1/accounts/:id/change-url', { params: { id }, body: { changeUrl } });
}
