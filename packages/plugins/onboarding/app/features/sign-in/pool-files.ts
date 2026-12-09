/**
 * THE PORT TO A LOGIN FILE for the Personal / Work choice: read what `config/logins/<id>.yaml` names, and set it. It uses the
 * kernel's own configuration-file routes (`GET` and `PUT /v1/config/file`, the same ones Settings › Files and every plugin's
 * settings write through), so the same grants, the same passkey step-up and the same "held until the owner confirms" apply
 * (a pool is not authority: the login file's loosening rule is about its budget, so this edit is never held for that).
 * A choice reads the file fresh and writes it back against that etag, changing only the `pool` key (`pool-file.ts`). If the
 * file moved in between it is read again and the write tried once more; a second miss is said out loud.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { LoginPool } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { poolOfFile, withPool } from './pool-file.ts';

const FileSchema = z.looseObject({ exists: z.boolean(), text: z.string(), etag: z.string().min(1) });
const WroteSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

export interface PoolFiles {
  /** The pool the login's file names (`undefined`: none), or `null` when the login has no file of its own to write to. */
  readonly read: (loginId: string) => Promise<LoginPool | undefined | null>;
  /** Names the pool in the login's file; `held` when the machine keeps the edit for its owner to confirm. */
  readonly set: (loginId: string, pool: LoginPool) => Promise<'applied' | 'held'>;
}

const pathOf = (loginId: string): string => `logins/${loginId}.yaml`;

const MOVED = 'This login changed while it was being marked, twice. Try again.';

/** The daemon's refusal for a file that moved since it was read. */
const isConflict = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'config_conflict';

export function poolFilesOf(client: PluginClient): PoolFiles {
  const file = async (loginId: string, quiet: boolean) =>
    FileSchema.parse(await client.call('GET /v1/config/file', { quiet, query: { path: pathOf(loginId) } }));
  const attempt = async (loginId: string, pool: LoginPool): Promise<'applied' | 'held'> => {
    const got = await file(loginId, false);
    if (!got.exists) throw new Error('This login has no file of its own to mark.');
    const wrote = WroteSchema.parse(
      await client.call('PUT /v1/config/file', {
        body: { path: pathOf(loginId), text: withPool(got.text, pool), etag: got.etag },
      }),
    );
    return wrote.outcome === 'pending' ? 'held' : 'applied';
  };
  return {
    read: async loginId => {
      const got = await file(loginId, true);
      return got.exists ? poolOfFile(got.text) : null;
    },
    set: async (loginId, pool) => {
      try {
        return await attempt(loginId, pool);
      } catch (cause) {
        if (!isConflict(cause)) throw cause;
      }
      try {
        return await attempt(loginId, pool);
      } catch (cause) {
        throw isConflict(cause) ? new Error(MOVED) : cause;
      }
    },
  };
}
