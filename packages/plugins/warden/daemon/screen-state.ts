import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { afterPersonKey, type ScreenState, screenState } from './lib/index.ts';

/** The reads a ferret's screen state is made of, besides the runner's own typing reading. Each answers `undefined` when it cannot be read. */
export interface ScreenReaders {
  /** Accounts' one yes or no: anything of the owner's open on the ferret. */
  accountsHold(sessionId: string): boolean | undefined;
  /** How many people have a SIDE terminal of the ferret's open. */
  viewers(sessionId: string): Promise<number | undefined>;
  /** How many people have the ferret's OWN pane open (the Console, a `tmux attach`). `undefined`: could not be read, which is held. */
  ownPane(sessionId: string): Promise<number | undefined>;
  /** How many browser pages the ferret holds. */
  pages(sessionId: string): Promise<number | undefined>;
}

/** The five facts one look read, as words a journal line can carry: a number or boolean, or `unread` when it could not be proved. */
export interface ScreenFactsRead {
  readonly accountsHold: string;
  readonly sideTerminals: string;
  readonly ownPane: string;
  readonly browserPages: string;
  readonly typing: string;
}

const said = (value: boolean | number | undefined): string => (value === undefined ? 'unread' : String(value));

/** Which of the five facts could not be read, as one line (`none` when every fact was). */
export const unreadOf = (facts: ScreenFactsRead): string => {
  const names = Object.entries(facts)
    .filter(([, value]) => value === 'unread')
    .map(([name]) => name);
  return names.length === 0 ? 'none' : names.join(',');
};

/**
 * What can be proved of one ferret's screen right now (`interactive-gate.ts`): the same hold reads the stuck ladder makes
 * before it types Escape (Accounts' hold, an open side terminal, a browser page) plus who has the ferret's OWN pane open (the Console, a `tmux attach`) plus ONE look at the pane for a person typing
 * in it (the runner's `observe`, which reads only and never presses). A read that fails is an unread fact, never a clear one.
 *
 * With a clock (`nowMs`, the daemon always passes one), a look that saw a person's key remembers WHEN (in this process): every
 * look inside the next `PERSON_KEY_QUIET_MS` reads `typing` even when the pane is quiet again. A restart forgets it, and the runner's own few-second reading is then all
 * there is: said in the docs as a declared gap.
 */
export function ferretScreenState(
  ferrets: Pick<FerretsApi, 'harness'>,
  readers: ScreenReaders,
  nowMs?: () => number,
  /** Told after EVERY look with the five facts it read, so a screen that reads `unknown` or `held` says which fact decided it. */
  onRead?: (sessionId: string, state: ScreenState, facts: ScreenFactsRead) => void,
): (sessionId: string, options?: { readonly sideTerminalsHold?: boolean }) => Promise<ScreenState> {
  const lastKey = new Map<string, number>();
  const typing = async (sessionId: string): Promise<boolean | undefined> => {
    const seen = await (await ferrets.harness?.(sessionId as FerretId))?.observe?.().catch(() => undefined);
    return seen?.ok === true ? seen.value.typing === true : undefined;
  };
  return async (sessionId, options) => {
    const [viewers, watchers, pages, typed] = await Promise.all([
      readers.viewers(sessionId).catch(() => undefined),
      readers.ownPane(sessionId).catch(() => undefined),
      readers.pages(sessionId).catch(() => undefined),
      typing(sessionId).catch(() => undefined),
    ]);
    const accountsHold = readers.accountsHold(sessionId);
    const read = screenState({ accountsHold, viewers, watchers, pages, typing: typed }, options);
    const state = nowMs === undefined ? read : afterPersonKey(read, lastKey.get(sessionId), nowMs());
    if (nowMs !== undefined && typed === true) lastKey.set(sessionId, nowMs());
    onRead?.(sessionId, state, {
      accountsHold: said(accountsHold),
      sideTerminals: said(viewers),
      ownPane: said(watchers),
      browserPages: said(pages),
      typing: said(typed),
    });
    return state;
  };
}
