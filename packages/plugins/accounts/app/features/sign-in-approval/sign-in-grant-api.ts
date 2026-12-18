/**
 * The browser's half of the just-in-time grant routes (`/v1/sign-in-grants*`), through the plugin client by route key.
 * Every answer is parsed by its schema. The yes is a person route: it sends the ask, the revision the card SHOWED and the
 * sign-ins it listed, and nothing the ferret wrote.
 */
import {
  type AnswerSignInGrantRequest,
  type SignInGrantAnswer,
  SignInGrantAnswerSchema,
  type SignInGrantList,
  SignInGrantListSchema,
} from '../../../contract/routes/index.ts';
import { quietInit, type ReadMode } from '../../lib/step-up-refusal.ts';
import type { AccountsClient } from '../../shell.tsx';

/** The cards waiting for a yes or a no. */
export async function listSignInGrants(client: AccountsClient, read: ReadMode = {}): Promise<SignInGrantList> {
  return SignInGrantListSchema.parse(await client.call('GET /v1/sign-in-grants', quietInit(read)));
}

/** The owner's yes or no to the card they saw. A `changed` answer granted nothing. */
export async function answerSignInGrant(
  client: AccountsClient,
  body: AnswerSignInGrantRequest,
): Promise<SignInGrantAnswer> {
  return SignInGrantAnswerSchema.parse(
    await client.call('POST /v1/sign-in-grants/:ask/answer', { params: { ask: body.ask }, body }),
  );
}
