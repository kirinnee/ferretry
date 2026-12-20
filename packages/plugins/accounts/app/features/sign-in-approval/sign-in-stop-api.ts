/**
 * The browser's half of the stopped-sign-in routes (`/v1/sign-in-stops*`), through the plugin client by route key. Every
 * answer is parsed by its schema. The answer is a person route and a choice, never a value.
 */
import {
  type SignInStopAnswer,
  SignInStopAnswerSchema,
  type SignInStopChoice,
  type SignInStopId,
  type SignInStopList,
  SignInStopListSchema,
} from '../../../contract/routes/index.ts';
import { quietInit, type ReadMode } from '../../lib/step-up-refusal.ts';
import type { AccountsClient } from '../../shell.tsx';

/** The stopped sign-ins waiting for the owner, each with its picture. */
export async function listSignInStops(client: AccountsClient, read: ReadMode = {}): Promise<SignInStopList> {
  return SignInStopListSchema.parse(await client.call('GET /v1/sign-in-stops', quietInit(read)));
}

/** The owner's choice for the request they saw. */
export async function answerSignInStop(
  client: AccountsClient,
  id: SignInStopId,
  choice: SignInStopChoice,
): Promise<SignInStopAnswer> {
  return SignInStopAnswerSchema.parse(
    await client.call('POST /v1/sign-in-stops/:id/answer', { params: { id }, body: { choice } }),
  );
}
