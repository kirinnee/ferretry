import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { type ScreenState, screenState } from './lib/index.ts';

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

/**
 * What can be proved of one ferret's screen right now (`interactive-gate.ts`): the same hold reads the stuck ladder makes
 * before it types Escape (Accounts' hold, an open side terminal, a browser page) plus who has the ferret's OWN pane open (the Console, a `tmux attach`) plus ONE look at the pane for a person typing
 * in it (the runner's `observe`, which reads only and never presses). A read that fails is an unread fact, never a clear one.
 */
export function ferretScreenState(
  ferrets: Pick<FerretsApi, 'harness'>,
  readers: ScreenReaders,
): (sessionId: string) => Promise<ScreenState> {
  const typing = async (sessionId: string): Promise<boolean | undefined> => {
    const seen = await (await ferrets.harness?.(sessionId as FerretId))?.observe?.().catch(() => undefined);
    return seen?.ok === true ? seen.value.typing === true : undefined;
  };
  return async sessionId => {
    const [viewers, watchers, pages, typed] = await Promise.all([
      readers.viewers(sessionId).catch(() => undefined),
      readers.ownPane(sessionId).catch(() => undefined),
      readers.pages(sessionId).catch(() => undefined),
      typing(sessionId).catch(() => undefined),
    ]);
    return screenState({ accountsHold: readers.accountsHold(sessionId), viewers, watchers, pages, typing: typed });
  };
}
