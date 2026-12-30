/**
 * The Jev key as the Warden's first-run page handles it: whether the machine's secret store holds one, and the one write
 * that puts one there. It never depends on Voice (a machine with Voice off can still have a key), and nothing here can read a
 * key back: the store answers names, the write answers nothing.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { WARDEN_JEV_KEY_REFERENCE } from '../../contract/jev-key.ts';
import type { WardenConfigView } from '../wire.ts';

/** The name the Jev key is filed under: the one `warden.yaml` names as `${secret:JEV_API_KEY}`. */
export const JEV_SECRET_NAME = WARDEN_JEV_KEY_REFERENCE.slice('${secret:'.length, -1);

/** Where the key stands. `not_named`: stored, but `warden.yaml` does not name it, so nothing is spent. `unknown`: it could not be read. */
export type JevStored = 'set' | 'missing' | 'not_named' | 'unknown';

/** What `GET /v1/secrets` answers that this reads: the names, never a value. */
const SecretNamesSchema = z.looseObject({
  health: z.enum(['ready', 'damaged']),
  secrets: z.array(z.looseObject({ name: z.string().min(1) })),
});

/**
 * Whether the Jev key is stored (and, from the settings view, named). QUIET: the page reads on its own, so a step-up the machine
 * wants is an `unknown` the page answers for, never a prompt nobody asked for. A damaged store is `unknown`, never "missing".
 */
export const readJevStored = async (
  client: Pick<PluginClient, 'call'>,
  named: WardenConfigView['jevKey'],
): Promise<JevStored> => {
  try {
    const list = SecretNamesSchema.parse(await client.call<unknown>('GET /v1/secrets', { quiet: true }));
    if (list.health === 'damaged') return 'unknown';
    if (!list.secrets.some(secret => secret.name === JEV_SECRET_NAME)) return 'missing';
    return named === 'not_named' ? 'not_named' : 'set';
  } catch {
    return 'unknown';
  }
};

/** Files the key in the secret store (`POST /v1/secrets`, the Vault's route). The value goes in and never comes back; it is never named in `warden.yaml`. */
export const putJevKey = async (client: Pick<PluginClient, 'call'>, value: string): Promise<void> => {
  await client.call<unknown>('POST /v1/secrets', { body: { name: JEV_SECRET_NAME, value } });
};
