import { useCallback, useEffect, useRef, useState } from 'react';
import { keyRefused, LoginChanged } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';

type LoginRead = Awaited<ReturnType<typeof readLogins>>;

type LoginReadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: LoginRead };

/**
 * The list on screen with only its numbers taken from a newer read. Numbers also say when a provider refuses a key, and
 * that moves the card to another group and opens or closes the box for a new key: with `hold` such a login keeps what it
 * shows, whole.
 */
const withUsageOf = (shown: LoginRead, fresh: LoginRead, hold: boolean): LoginRead => {
  const usage = new Map(fresh.logins.map(login => [login.id, login.usage]));
  return {
    ...shown,
    logins: shown.logins.map(login => {
      const next = { ...login, usage: usage.get(login.id) ?? login.usage };
      return hold && keyRefused(next) !== keyRefused(login) ? login : next;
    }),
  };
};

/**
 * The logins on screen and two ways to renew them, both a person's own act: `reload` reads the whole list again, `settle`
 * shows what the background held back. A `logins.changed` comes at any moment, also while someone types a key, so it
 * brings numbers only and moves nothing. Reads are ordered by when they STARTED: an older one never undoes a newer one.
 */
export function useLoginReads(
  client: LoginsClient,
): readonly [state: LoginReadState, reload: () => Promise<void>, settle: () => void] {
  const [state, setState] = useState<LoginReadState>({ kind: 'loading' });
  const started = useRef(0);
  /** The newest whole list asked for, the newest one drawn, and the newest numbers any background read brought. */
  const asked = useRef(0);
  const drawn = useRef(0);
  const numbers = useRef<{ readonly at: number; readonly list: LoginRead } | null>(null);

  const showNumbers = useCallback((hold: boolean): void => {
    const newest = numbers.current;
    if (newest === null || newest.at < drawn.current) return;
    setState(shown =>
      shown.kind === 'ready' ? { kind: 'ready', list: withUsageOf(shown.list, newest.list, hold) } : shown,
    );
  }, []);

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
