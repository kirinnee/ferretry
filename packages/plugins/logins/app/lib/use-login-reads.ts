import { useCallback, useEffect, useRef, useState } from 'react';
import { keyRefused, LoginChanged } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';

/** The default `holding`: one object for every render, so no hook below sees a new dependency each time. */
const NOTHING_HELD: { readonly current: ReadonlySet<string> } = { current: new Set() };

type LoginRead = Awaited<ReturnType<typeof readLogins>>;

type LoginReadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: LoginRead };

/**
 * The list on screen with what a newer read changed that nobody is in the middle of. The logins already shown keep what they
 * show and take only their numbers (numbers also say when a provider refuses a key, and that moves the card to another group
 * and opens or closes the box for a new key: with `hold` such a login keeps what it shows, whole). A login the page does not
 * hold yet is ADDED, after the others, so one added anywhere shows at once. A login the machine no longer has goes, unless
 * `holding` names it (its page or a box of its card is open: with `hold` it stays until that is closed).
 *
 * A login the BACKGROUND added is not the page's own yet: it keeps taking the whole newer row (`adopted`), so "Needs sign-in" becomes
 * "ready" when the person signs in at the terminal, until the page holds it open or a whole read of the list comes (then it is the
 * page's like every other, and `adopted` is emptied).
 */
const withUsageOf = (
  shown: LoginRead,
  fresh: LoginRead,
  hold: boolean,
  holding: ReadonlySet<string>,
  adopted: Set<string>,
): LoginRead => {
  const usage = new Map(fresh.logins.map(login => [login.id, login.usage]));
  const there = new Set(shown.logins.map(login => login.id));
  for (const login of fresh.logins) if (!there.has(login.id)) adopted.add(login.id);
  const whole = new Map(fresh.logins.map(login => [login.id, login]));
  return {
    ...shown,
    logins: [
      ...shown.logins
        .filter(login => usage.has(login.id) || (hold && holding.has(login.id)))
        .map(login => {
          const newer = whole.get(login.id);
          if (adopted.has(login.id) && !holding.has(login.id) && newer !== undefined) return newer;
          const next = { ...login, usage: usage.get(login.id) ?? login.usage };
          return hold && keyRefused(next) !== keyRefused(login) ? login : next;
        }),
      ...fresh.logins.filter(login => !there.has(login.id)),
    ],
  };
};

/**
 * The logins on screen and two ways to renew them, both a person's own act: `reload` reads the whole list again, `settle`
 * shows what the background held back. A `logins.changed` comes at any moment, also while someone types a key, so it
 * brings numbers only and moves nothing. Reads are ordered by when they STARTED: an older one never undoes a newer one.
 */
export function useLoginReads(
  client: LoginsClient,
  /** The ids whose page or a box of whose card is open now: the background never takes such a login away. */
  holding: { readonly current: ReadonlySet<string> } = NOTHING_HELD,
): readonly [state: LoginReadState, reload: () => Promise<void>, settle: () => void] {
  const [state, setState] = useState<LoginReadState>({ kind: 'loading' });
  const started = useRef(0);
  /** The newest whole list asked for, the newest one drawn, and the newest numbers any background read brought. */
  const asked = useRef(0);
  const drawn = useRef(0);
  const numbers = useRef<{ readonly at: number; readonly list: LoginRead } | null>(null);
  /** The logins the background added since the last whole read: they take whole newer rows until someone holds them. */
  const adopted = useRef(new Set<string>());

  const showNumbers = useCallback(
    (hold: boolean): void => {
      const newest = numbers.current;
      if (newest === null || newest.at < drawn.current) return;
      setState(shown =>
        shown.kind === 'ready'
          ? { kind: 'ready', list: withUsageOf(shown.list, newest.list, hold, holding.current, adopted.current) }
          : shown,
      );
    },
    [holding],
  );

  const readUsage = useCallback(async (): Promise<void> => {
    started.current += 1;
    const at = started.current;
    try {
      const list = await readLogins(client);
      if (at < (numbers.current?.at ?? 0)) return;
      numbers.current = { at, list };
      showNumbers(true);
    } catch {
      // The list on screen stays as it is.
    }
  }, [client, showNumbers]);

  const reload = useCallback(async (): Promise<void> => {
    started.current += 1;
    const at = started.current;
    asked.current = at;
    try {
      const list = await readLogins(client);
      if (at < drawn.current) return;
      drawn.current = at;
      adopted.current.clear();
      setState({ kind: 'ready', list });
      showNumbers(false);
    } catch (error) {
      // An older read that fails says nothing about the newer one.
      if (at === asked.current) setState({ kind: 'failed', sentence: refusalSentence(error) });
    }
  }, [client, showNumbers]);

  const settle = useCallback(() => showNumbers(false), [showNumbers]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => client.subscribe?.(LoginChanged, () => void readUsage()), [client, readUsage]);

  return [state, reload, settle];
}
