/**
 * What this half does with the Vault's secrets route (`POST /v1/secrets`, `GET /v1/secrets`), both governed by the Vault:
 *
 * - {@link heldSecretNames}: the NAMES the Vault already holds, so a pasted key never lands on one without the person's say-so.
 * - {@link saveSecret}: a key a person pasted, filed under the secret NAME the preset gives it.
 *
 * A value goes in the request body and nowhere else: it is not returned, logged, kept in a field or put in a login
 * file — the login only ever holds the `${secret:NAME}` reference. The list answer is parsed by the Vault's own strict
 * schema, so an answer that carries a value is refused here rather than held in browser memory.
 */

import { SecretListSchema } from '@ferretry/core-vault/contract';
import { type LoginsClient, refusalCode, refusalSentence } from './client.ts';

const PUT_ROUTE = 'POST /v1/secrets' as const;
const LIST_ROUTE = 'GET /v1/secrets' as const;

class SecretStoreUnreadable extends Error {
  override readonly name = 'SecretStoreUnreadable';
  constructor(diagnosis: string | undefined) {
    super(
      `The secret store on this machine cannot be read, so nothing was saved.${diagnosis === undefined ? '' : ` ${diagnosis}`}`,
    );
  }
}

/**
 * A daemon older than this app refuses a save that says "only if there is none": it does not know the words. Settings › Secrets
 * saves without them, so it works there. Any other refused body keeps the daemon's own reason.
 */
export class SecretStoreOutdated extends Error {
  override readonly name = 'SecretStoreOutdated';
  constructor(name: string) {
    super(
      `Ferretry on this machine is older than this app, so the key was not saved. Update it there, or add the key as ${name} in Settings › Secrets.`,
    );
  }
}

/**
 * The names of the MACHINE's secrets the Vault holds: the ones a login reads and {@link saveSecret} writes. One project's or
 * one ferret's secret of the same name is another secret, and never counts. Never a value. A store that cannot be read
 * lists nothing, which is not "holds nothing": that is refused, so no caller writes over a name it could not see.
 */
export async function heldSecretNames(client: LoginsClient): Promise<ReadonlySet<string>> {
  const { health, diagnosis, secrets } = SecretListSchema.parse(await client.call(LIST_ROUTE));
  if (health !== 'ready') throw new SecretStoreUnreadable(diagnosis);
  return new Set(secrets.filter(secret => secret.scope === undefined).map(secret => secret.name));
}

/**
 * Files `value` under `name` in the Vault. A name the Vault holds by then is left as it is and answered `exists`: the
 * daemon looks and writes in one step, so a key saved from another device in between is safe. `replace` writes over it,
 * and a caller passes that only when the person said so.
 */
export async function saveSecret(
  client: LoginsClient,
  name: string,
  value: string,
  replace = false,
): Promise<'saved' | 'exists'> {
  try {
    await client.call(PUT_ROUTE, { body: { name, value, ...(replace ? {} : { onlyNew: true }) } });
    return 'saved';
  } catch (error) {
    if (!replace && refusalCode(error) === 'secret_exists') return 'exists';
    if (
      !replace &&
      refusalCode(error) === 'invalid_request' &&
      refusalSentence(error).includes('Unrecognized key: "onlyNew"')
    )
      throw new SecretStoreOutdated(name);
    throw error;
  }
}

/**
 * Files a key of an endpoint of the person's own under a name no other endpoint holds: `base` when the Vault has none, else the
 * first free `base_2`, `base_3`…. A name taken in the same moment (saved from another device after the list was read) is never
 * reused, never asked about, and never replaced: the next free one is tried. Answers the name the key went under.
 */
export async function saveUnderFreeName(
  client: LoginsClient,
  base: string,
  value: string,
  held: ReadonlySet<string>,
): Promise<string> {
  const seen = new Set(held);
  for (;;) {
    const name = freeName(base, seen);
    if ((await saveSecret(client, name, value)) === 'saved') return name;
    seen.add(name);
  }
}

/** `base` when the Vault has none, else the first free `base_2`, `base_3`…. */
export const freeName = (base: string, held: ReadonlySet<string>): string =>
  held.has(base) ? freeVaultName(base, held) : base;

/** The first name `NAME_2`, `NAME_3`… the Vault does not hold: a second endpoint's key must not share the first one's. */
const freeVaultName = (base: string, held: ReadonlySet<string>): string => {
  for (let n = 2; ; n += 1) if (!held.has(`${base}_${String(n)}`)) return `${base}_${String(n)}`;
};
