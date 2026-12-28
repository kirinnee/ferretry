/**
 * Whether `warden.yaml` holds a version waiting for the owner, from the daemon's own config status
 * (`GET /v1/config/status`: names the files that wait). A quiet read: the Warden page reads it on its own, so a step-up the
 * machine wants is a refusal this answers for (`null`, no line), never a prompt nobody asked for.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';

const WARDEN_FILE = 'warden.yaml';

const Status = z.looseObject({ pending: z.array(z.looseObject({ path: z.string() })) });

/** `true`: a change waits; `false`: none does; `null`: the status could not be read, which is never a "no". */
export const readWardenPending = async (client: Pick<PluginClient, 'call'>): Promise<boolean | null> => {
  try {
    const status = Status.parse(await client.call<unknown>('GET /v1/config/status', { quiet: true }));
    return status.pending.some(held => held.path === WARDEN_FILE);
  } catch {
    return null;
  }
};
