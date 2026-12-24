import { useCallback, useEffect, useRef, useState } from 'react';
import { LoginChanged } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';

type LoginRead = Awaited<ReturnType<typeof readLogins>>;

type LoginReadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: LoginRead };

/** The list on screen with only its numbers taken from a newer read: no card moves, appears or goes, and no form closes. */
const withUsageOf = (shown: LoginRead, fresh: LoginRead): LoginRead => {
  const usage = new Map(fresh.logins.map(login => [login.id, login.usage]));
  return { ...shown, logins: shown.logins.map(login => ({ ...login, usage: usage.get(login.id) ?? login.usage })) };
};

/**
 * The logins on screen, and the way to read them again. `reload` is a person's own act and takes the whole list. A
 * `logins.changed` comes at any moment, also while someone signs in or types a key, so it brings the numbers only. The
 * numbers of the read that STARTED last stand: an older answer that arrives late never replaces them.
 */
export function useLoginReads(client: LoginsClient): readonly [LoginReadState, () => Promise<void>] {
  const [state, setState] = useState<LoginReadState>({ kind: 'loading' });
  const started = useRef(0);

  const readUsage = useCallback(async (): Promise<void> => {
    started.current += 1;
    const mine = started.current;
    try {
      const fresh = await readLogins(client);
      if (mine !== started.current) return;
      setState(shown => (shown.kind === 'ready' ? { kind: 'ready', list: withUsageOf(shown.list, fresh) } : shown));
    } catch {
      // The list on screen stays as it is.
    }
  }, [client]);

  const reload = useCallback(async (): Promise<void> => {
    started.current += 1;
    const mine = started.current;
    try {
      setState({ kind: 'ready', list: await readLogins(client) });
    } catch (error) {
      setState({ kind: 'failed', sentence: refusalSentence(error) });
      return;
    }
    // A read that started after this one may hold newer numbers than the list just drawn.
    if (mine !== started.current) void readUsage();
  }, [client, readUsage]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => client.subscribe?.(LoginChanged, () => void readUsage()), [client, readUsage]);

  return [state, reload];
}
