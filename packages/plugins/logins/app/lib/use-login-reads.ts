import { type BackgroundRead, type ListOnPage, useListOfNow } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import { keyRefused, LoginChanged } from '../../contract/index.ts';
import { isResting } from '../../contract/resting.ts';
import { type LoginsClient, refusalSentence } from './client.ts';
import { readLogins } from './logins-api.ts';

/** The default `holding`: one object for every render, so no hook below sees a new dependency each time. */
const NOTHING_HELD: { readonly current: ReadonlySet<string> } = { current: new Set() };

type LoginRead = Awaited<ReturnType<typeof readLogins>>;

/** Ready, or a Claude login at rest: both are drawn alike, in the same group and with the same buttons, and neither asks anything of a person. */
const atEase = (login: LoginRead['logins'][number]): boolean => login.status.word === 'ready' || isResting(login);

type LoginReadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: LoginRead };

/**
 * The list on screen with what a newer read changed that nobody is in the middle of. The logins already shown keep what they
 * show and take only their numbers, and with them whether a login rests or is ready again: its words hang on the same key as its number,
 * and no card moves by it (numbers also say when a provider refuses a key, and that moves the card to another group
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
          const next = {
            ...login,
            ...(newer !== undefined && atEase(login) && atEase(newer)
              ? { status: newer.status, renewal: newer.renewal }
              : {}),
            usage: usage.get(login.id) ?? login.usage,
          };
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
 *
 * A page left open looks at the age of its list itself (`useListOfNow`, the rule Status keeps too): it brings the numbers the same quiet
 * way, never as `reload` does, and draws the page again every half minute, so the ages on it go on.
 */
export function useLoginReads(
  client: LoginsClient,
  /** The ids whose page or a box of whose card is open now: the background never takes such a login away. */
  holding: { readonly current: ReadonlySet<string> } = NOTHING_HELD,
  now: () => number = Date.now,
): readonly [state: LoginReadState, reload: () => Promise<void>, settle: () => void] {
  const [state, setState] = useState<LoginReadState>({ kind: 'loading' });
  /** When the numbers on screen left the machine, or when the list could not be read at all. */
  const [times, setTimes] = useState<ListOnPage>({});
  const clock = useRef(now);
  clock.current = now;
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

  /** Brings the numbers to the list on screen; throws when they could not be read, and the list stays as it is. */
  const readUsage = useCallback(
    async (call?: BackgroundRead): Promise<void> => {
      started.current += 1;
      const at = started.current;
      const leftAt = clock.current();
      const list = await readLogins(client, call);
      if (at < (numbers.current?.at ?? 0)) return;
      numbers.current = { at, list };
      showNumbers(true);
      setTimes(held => (held.readAt === undefined ? held : { readAt: Math.max(held.readAt, leftAt) }));
    },
    [client, showNumbers],
  );

  const reload = useCallback(async (): Promise<void> => {
    started.current += 1;
    const at = started.current;
    const leftAt = clock.current();
    asked.current = at;
    try {
      const list = await readLogins(client);
      if (at < drawn.current) return;
      drawn.current = at;
      adopted.current.clear();
      setState({ kind: 'ready', list });
      setTimes({ readAt: leftAt });
      showNumbers(false);
    } catch (error) {
      // An older read that fails says nothing about the newer one.
      if (at !== asked.current) return;
      setState({ kind: 'failed', sentence: refusalSentence(error) });
      setTimes({ failedAt: clock.current() });
    }
  }, [client, showNumbers]);

  const settle = useCallback(() => showNumbers(false), [showNumbers]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => client.subscribe?.(LoginChanged, () => void readUsage().catch(() => undefined)), [client, readUsage]);
  // With no list on screen there is nothing to bring numbers to, and nobody is typing in it: the whole list is read.
  useListOfNow(times, async call => await (state.kind === 'ready' ? readUsage(call) : reload()), now);

  return [state, reload, settle];
}
