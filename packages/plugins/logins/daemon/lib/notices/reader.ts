import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '../../../contract/index.ts';
import { movePlace } from './moves-allowed.ts';
import type { LoginNoticeReader } from './types.ts';

interface ReaderDeps {
  /** Logins' own list (`LoginsApi.list`). */
  readonly list: () => Promise<{ readonly logins: readonly LoginView[] }>;
  /** A token login's issue time, from its file; `undefined` for any other login. */
  readonly tokenIssuedAt: (loginId: string) => Instant | undefined;
  /** Where the login goes, as its file says it (`addressOf`). */
  readonly address: (loginId: string) => string;
  /** Whether anybody ever wrote the login's answer to automatic moves into its file. */
  readonly movesSet: (loginId: string) => boolean;
  /** Ferrets, when that plugin is on. Absent: nobody is counted as waiting. */
  readonly ferrets: () => Pick<FerretsApi, 'list'> | undefined;
}

/**
 * The notice pass's input: each login's counter, label and `ended` level, a token login's issue time and how many live
 * ferrets are on it. (The core summary carries no `login_ended` status yet, the core mark is not acted on; every live ferret on an
 * ended login is the set that mark will cover, so it is counted by login.) Ferrets off, or a Ferrets read that fails, leaves the count out (not known is not none: the item is raised loud) and names no `waiters`, and never throws.
 * `signedInAt` is left absent: no source gives a Claude subscription sign-in's time yet.
 */
export function loginNoticeReader(deps: ReaderDeps): LoginNoticeReader {
  return {
    rows: async () => {
      const { logins } = await deps.list();
      const ended = new Set(logins.filter(login => login.ended !== undefined).map(login => login.id));
      const waiting = ended.size === 0 ? undefined : await liveByLogin(deps.ferrets(), ended);
      return logins.map(login => ({
        id: login.id,
        ...(login.label === undefined ? {} : { label: login.label }),
        place: movePlace(login, deps.address(login.id)),
        ...(login.allowAutoMove === true
          ? { moves: deps.movesSet(login.id) ? ('set' as const) : ('unset' as const) }
          : {}),
        ...(login.signInCounter === undefined ? {} : { signInCounter: login.signInCounter }),
        ...(login.ended === undefined ? {} : { ended: login.ended }),
        ...(login.sharedWithTerminal ? { terminal: true as const } : {}),
        // Not counted (Ferrets off, or its read failed) leaves `waiting` out, and out is LOUD (`endedUrgency`): only a counted 0 is quiet.
        ...(login.ended === undefined || waiting === undefined ? {} : { waiting: waiting.get(login.id)?.length ?? 0 }),
        ...(login.ended === undefined || waiting === undefined ? {} : { waiters: waiting.get(login.id) ?? [] }),
        ...(deps.tokenIssuedAt(login.id) === undefined ? {} : { tokenIssuedAt: deps.tokenIssuedAt(login.id) }),
      }));
    },
  };
}

/** One list read of the live ferrets for the whole pass, by ended login; `undefined` when they cannot be read. */
async function liveByLogin(
  ferrets: Pick<FerretsApi, 'list'> | undefined,
  ended: ReadonlySet<string>,
): Promise<ReadonlyMap<string, readonly string[]> | undefined> {
  if (ferrets === undefined) return undefined;
  const byLogin = new Map<string, string[]>();
  try {
    for (const ferret of await ferrets.list({ live: true }))
      if (ferret.login !== undefined && ended.has(ferret.login))
        byLogin.set(ferret.login, [...(byLogin.get(ferret.login) ?? []), ferret.id]);
  } catch {
    return undefined;
  }
  return byLogin;
}
