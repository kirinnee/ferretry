/**
 * The app's half of the secret store.
 *
 * THERE IS NO READ HERE, and there is nothing to add: no ORDINARY route returns a value, so a browser cannot obtain one
 * by listing however it asks. What this module can do is list what exists, replace one, and delete one — write-only in,
 * masked forever after. The one exception is the owner's per-value Reveal: a separate, passkey-bound call made by the
 * shared reveal sheet (`@ferretry/app` `OwnerReveal`), never by this module.
 *
 * Every call goes through the machine's plugin client. A secret belongs to a MACHINE, so nothing here is cached at
 * module scope and every function takes the client it speaks through.
 */
import {
  EVERY_TERMINAL_PAUSED,
  EVERY_TERMINAL_WARNING,
  EveryTerminalAnswerSchema,
  PutSecretBodySchema,
  RemovedSecretSchema,
  type PutSecretLimitsBody,
  PutSecretLimitsBodySchema,
  SecretLimitsResultSchema,
  type SecretLimitsResult,
  type SecretList,
  SecretListSchema,
  type SecretSummary,
  SecretSummarySchema,
} from '../../../contract/index.ts';
import type { VaultClient } from '../../shell.tsx';

const LIST_ROUTE = 'GET /v1/secrets';
const PUT_ROUTE = 'POST /v1/secrets';
const REMOVE_ROUTE = 'DELETE /v1/secrets/:name';
const EVERY_TERMINAL_ON = 'PUT /v1/secrets/:name/every-terminal';
const EVERY_TERMINAL_OFF = 'DELETE /v1/secrets/:name/every-terminal';
const KEEP_ROUTE = 'POST /v1/secrets/:name/keep';
const LIMITS_ROUTE = 'PUT /v1/secrets/:name/limits';

/** `pressed`: the owner pressed for this read (a retry after a cancelled passkey prompt), so it may ask again. */
export async function listSecrets(client: VaultClient, pressed = false): Promise<SecretList> {
  return SecretListSchema.parse(await (pressed ? client.call(LIST_ROUTE, { quiet: false }) : client.call(LIST_ROUTE)));
}

/** Stores or replaces a value. There is no matching read, by design. */
export async function putSecret(client: VaultClient, name: string, value: string): Promise<SecretSummary> {
  return SecretSummarySchema.parse(await client.call(PUT_ROUTE, { body: PutSecretBodySchema.parse({ name, value }) }));
}

/** `key` is the machine name, or a scoped key (`project:<id>:NAME`) for a project's or a ferret's secret. */
export async function removeSecret(client: VaultClient, key: string): Promise<void> {
  RemovedSecretSchema.parse(await client.call(REMOVE_ROUTE, { params: { name: key } }));
}

/** Keeps a ferret's secret after the ferret ends. The owner's word about the entry; nothing is read. */
export async function keepSecret(client: VaultClient, key: string): Promise<void> {
  await client.call(KEEP_ROUTE, { params: { name: key } });
}

/**
 * Sets a secret's limits: narrowing applies at once, a widening is held for the owner (the answer lists what waits).
 * `key` is the STORED key (the machine's plain name, or `project:<id>:NAME` / `ferret:<id>:NAME`): limits belong to
 * the one scoped secret a row shows, never to a wider same-named secret it hides.
 */
export async function putSecretLimits(
  client: VaultClient,
  key: string,
  body: PutSecretLimitsBody,
): Promise<SecretLimitsResult> {
  return SecretLimitsResultSchema.parse(
    await client.call(LIMITS_ROUTE, { params: { name: key }, body: PutSecretLimitsBodySchema.parse(body) }),
  );
}

/**
 * Marks a secret "In every terminal", or takes the mark off. Turning it ON asks a governed device for a passkey (the plugin
 * client carries the prompt); turning it OFF asks nothing. Neither answers a value.
 */
export async function setEveryTerminal(client: VaultClient, name: string, on: boolean): Promise<void> {
  EveryTerminalAnswerSchema.parse(await client.call(on ? EVERY_TERMINAL_ON : EVERY_TERMINAL_OFF, { params: { name } }));
}

/** Said beside every "In every terminal" switch, verbatim from the design: the owner reads it BEFORE turning one on. */
export const EVERY_TERMINAL_LABEL = 'In every terminal';
export { EVERY_TERMINAL_PAUSED, EVERY_TERMINAL_WARNING };

/**
 * What the screen renders for a value. It is a constant rather than a length-derived run of dots: the length of a
 * credential narrows a guess, and the daemon does not send it anyway.
 */
export const SECRET_MASK = '••••••••••••';

/**
 * The sentence that must appear beside the store. "Agents cannot see these" is FALSE and someone who believes it will
 * hand an untrusted agent a production credential. This is the true version, exported so the surface and its test
 * cannot drift apart on the wording.
 */
export const SECRET_PROMISE =
  'Env vars for the programs ferrets run. The value goes into the command Ferretry runs, never into the agent, and never appears in a transcript. The list sends this browser names and dates, never a value.';

/** Shown beside Reveal only: the one owner-only exception to "the list sends no value". */
export const SECRET_REVEAL_NOTE =
  'The one exception is Reveal: you, on a paired device, with a fresh passkey for that one value. It shows for 30 seconds and is never stored.';

export const SECRET_LIMIT =
  'This does not stop an agent that is deliberately trying to leak a secret it is allowed to use. It is the boundary sudo has.';
