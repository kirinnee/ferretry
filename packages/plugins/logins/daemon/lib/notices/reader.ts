import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '../../../contract/index.ts';
import type { LoginNoticeReader } from './types.ts';

interface ReaderDeps {
  /** Logins' own list (`LoginsApi.list`). */
  readonly list: () => Promise<{ readonly logins: readonly LoginView[] }>;
  /** A token login's issue time, from its file; `undefined` for any other login. */
  readonly tokenIssuedAt: (loginId: string) => Instant | undefined;
  /** Ferrets, when that plugin is on. Absent: nobody is counted as waiting. */
  readonly ferrets: () => Pick<FerretsApi, 'list'> | undefined;
}

/**
 * The notice pass's input: each login's counter, label and `ended` level, a token login's issue time and how many live
 * ferrets are on it. (The core summary carries no `login_ended` status yet, the core mark is not acted on; every live ferret on an
 * ended login is the set that mark will cover, so it is counted by login.) Ferrets off, or a Ferrets read that fails, counts as none waiting and never throws.
 * `signedInAt` is left absent: no source gives a Claude subscription sign-in's time yet.
 */
export function loginNoticeReader(deps: ReaderDeps): LoginNoticeReader {
  return {
    rows: async () => {
      const { logins } = await deps.list();
      const ended = new Set(logins.filter(login => login.ended !== undefined).map(login => login.id));
      const waiting = ended.size === 0 ? new Map<string, number>() : await liveByLogin(deps.ferrets(), ended);
      return logins.map(login => ({
        id: login.id,
        ...(login.label === undefined ? {} : { label: login.label }),
        ...(login.signInCounter === undefined ? {} : { signInCounter: login.signInCounter }),
        ...(login.ended === undefined ? {} : { ended: login.ended }),
        ...(login.sharedWithTerminal ? { terminal: true as const } : {}),
        ...(login.ended === undefined ? {} : { waiting: waiting.get(login.id) ?? 0 }),
        ...(deps.tokenIssuedAt(login.id) === undefined ? {} : { tokenIssuedAt: deps.tokenIssuedAt(login.id) }),
      }));
    },
  };
}

/** One list read of the live ferrets for the whole pass, counted per ended login. */
async function liveByLogin(
  ferrets: Pick<FerretsApi, 'list'> | undefined,
  ended: ReadonlySet<string>,
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  if (ferrets === undefined) return counts;
  try {
    for (const ferret of await ferrets.list({ live: true }))
      if (ferret.login !== undefined && ended.has(ferret.login))
        counts.set(ferret.login, (counts.get(ferret.login) ?? 0) + 1);
  } catch {
    return new Map();
  }
  return counts;
}
