/**
 * The app's half of the input bridge: read a ferret's open requests, deliver one, cancel one.
 *
 * Every call goes through the machine's plugin client by the manifest's route key, and nothing is cached at module
 * scope: a request belongs to one machine's ferret. The deliver body is the only place a value travels, padded, and
 * this module never keeps it. The shapes are the contract's (`contract/inputs-wire.ts`), the same declarations the
 * daemon answers with.
 */
import { z } from 'zod';
import {
  type InputDeliverBody,
  type InputDeliverResult,
  InputDeliverResultSchema,
  type InputRequest,
  InputRequestSchema,
  type InputShot,
  InputShotSchema,
  type SignInSaveBody,
  type SignInSaveResult,
  SignInSaveResultSchema,
} from '../../contract/index.ts';
import type { VaultClient } from '../shell.tsx';

const LIST_ALL_ROUTE = 'GET /v1/input-requests';
const LIST_ROUTE = 'GET /v1/ferrets/:ferretId/input-requests';
export const DELIVER_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/deliver';
const SHOT_ROUTE = 'GET /v1/ferrets/:ferretId/input-requests/:requestId/shot';
const CANCEL_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/cancel';
const SAVE_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/save';
const APPROVE_FORM_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form';

/** A listed request this build can read, or one it cannot (a newer daemon's), kept apart so the owner is told to update. */
export type ListedRequest =
  | { readonly kind: 'open'; readonly request: InputRequest }
  | { readonly kind: 'unreadable'; readonly id: string | undefined };

/** A ferret's open requests; each is read on its own, so one card this build cannot parse never fails the others. */
export async function listInputRequests(client: VaultClient, ferretId: string): Promise<readonly ListedRequest[]> {
  return readListed(await client.call(LIST_ROUTE, { params: { ferretId } }));
}

/** Every open request on the machine, for the modal that shows them when the app opens. A quiet read: it asks for nothing. */
export async function listAllInputRequests(client: VaultClient): Promise<readonly ListedRequest[]> {
  return readListed(await client.call(LIST_ALL_ROUTE, { quiet: true }));
}

function readListed(answer: unknown): readonly ListedRequest[] {
  const { requests } = z.looseObject({ requests: z.array(z.unknown()) }).parse(answer);
  return requests.map((each): ListedRequest => {
    const parsed = InputRequestSchema.safeParse(each);
    if (parsed.success) return { kind: 'open', request: parsed.data };
    const id = z.looseObject({ id: z.string() }).safeParse(each);
    return { kind: 'unreadable', id: id.success ? id.data.id : undefined };
  });
}

type Ids = Pick<InputRequest, 'id' | 'sessionId'>;

export async function deliverInput(
  client: VaultClient,
  request: Ids,
  body: InputDeliverBody,
): Promise<InputDeliverResult> {
  return InputDeliverResultSchema.parse(
    await client.call(DELIVER_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id }, body }),
  );
}

/**
 * Yes to a form's picture (W1-12c): the machine records the form as seen and runs the fill again. Sends no value; the
 * answer is the request as the card reads it now (gone from the list when the fill went through).
 */
export async function approveForm(client: VaultClient, request: Ids): Promise<InputRequest> {
  return InputRequestSchema.parse(
    await client.call(APPROVE_FORM_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id }, body: {} }),
  );
}

/** The owner's answer to a finished sign-in's Save question (Save or Not now); the answer is the sentence the card shows. */
export async function saveSignIn(client: VaultClient, request: Ids, body: SignInSaveBody): Promise<SignInSaveResult> {
  return SignInSaveResultSchema.parse(
    await client.call(SAVE_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id }, body }),
  );
}

export async function cancelInput(client: VaultClient, request: Ids): Promise<void> {
  await client.call(CANCEL_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id }, body: {} });
}

/**
 * The picture of a page request's fields, taken before anything was typed (the owner's card only; the daemon holds it in
 * memory and serves it while the request waits). Only a request marked `pictured` has one. The bytes are returned to
 * the one caller that draws them and are kept nowhere here.
 */
export async function readInputShot(client: VaultClient, request: Ids): Promise<InputShot> {
  return InputShotSchema.parse(
    await client.call(SHOT_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id } }),
  );
}

const OBSERVE_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/observe';

/**
 * Asks the machine to look at one request's target again, so a card that has sat open is redrawn from what the target
 * shows now (the daemon holds only the facts it last saw). Types nothing and returns nothing: the caller reads the list
 * again for the redrawn card. A machine that cannot answer leaves the card as it was.
 */
export async function observeInput(client: VaultClient, request: Ids): Promise<void> {
  await client.call(OBSERVE_ROUTE, { params: { ferretId: request.sessionId, requestId: request.id }, body: {} });
}
