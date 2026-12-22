import { createContext, type ReactNode, useContext } from 'react';
import type { PendingComment, PosterAnswer } from '../../../contract/index.ts';
import type { ConversationEnqueueSend } from '@ferretry/plugin-conversation/contract';
import type { PullAddress, PullsClient } from '../../lib/client.ts';
import type { PendingEntry } from './pending.ts';
import type { DiffRange } from './quote.ts';

/** What every composer under one PR page needs, and the three ways text reaches the page's comment draft. */
export interface ComposeValue {
  readonly client: PullsClient;
  readonly address: PullAddress;
  /** The PR's own address on GitHub: where the preview's "open on GitHub" links go. */
  readonly pullUrl: string;
  /** The head commit the page shows now (a diff-line comment is bound to the one it was selected on). */
  readonly headSha: string;
  /** The account a post goes out as (id and login); `undefined` while it is being read, `null` when there is none. */
  readonly poster: PosterAnswer | null | undefined;
  /** Reads the account again (the daemon said it changed). */
  readonly recheckPoster: () => void;
  /** The PR page reads itself again (a post changed it, or may have). */
  readonly changed: () => void;
  /** The review threads are read again (the same reload `useThreads` takes through `reload`). */
  readonly reloadThreads: () => void;
  /** Counts the thread reloads asked for; `useThreads` reads again whenever it moves. */
  readonly threadsReload: number;
  /** Adds a quote to the comment draft, opening it when it is closed. */
  readonly quote: (selected: string, range?: DiffRange) => void;
  /** Opens a comment on diff lines. `false` when another draft with text in it is open. */
  readonly commentOnLines: (range: DiffRange) => boolean;
  /** Opens a blank comment on the PR. */
  readonly openComment: () => void;
  /** The pull request's author: GitHub does not let them approve it, and the Review sheet says so before they try. */
  readonly author: string;
  /** Line comments held for the next review, oldest first. */
  readonly pending: readonly PendingEntry[];
  /** Holds a line comment for the next review, against the head commit the page shows now. */
  readonly addPending: (comment: PendingComment) => void;
  readonly removePending: (key: string) => void;
  /** Opens the Review sheet. */
  readonly openReview: () => void;
  /**
   * Starts a message to a ferret with the selected text quoted in it (`range` heads a diff selection; `kept` is the
   * selection itself, held in view while the message is open). `undefined` when this machine has no Conversation to send
   * it through: then the selection offers no such action.
   */
  readonly sendToFerret: ((selected: string, range?: DiffRange, kept?: Range) => void) | undefined;
  /** The machine's door to a ferret's message box (`conversation.enqueue-send`), when Conversation is there. */
  readonly enqueueSend: ConversationEnqueueSend['enqueueSend'] | undefined;
}

const ComposeContext = createContext<ComposeValue | undefined>(undefined);

export function useCompose(): ComposeValue {
  const value = useContext(ComposeContext);
  if (value === undefined) throw new Error('a composer was drawn outside the PR page');
  return value;
}

/** For a part that works with or without a PR page around it (a quote scope in a test): `undefined` when there is none. */
export const useMaybeCompose = (): ComposeValue | undefined => useContext(ComposeContext);

export function ComposeFrame({ value, children }: { readonly value: ComposeValue; readonly children: ReactNode }) {
  return <ComposeContext.Provider value={value}>{children}</ComposeContext.Provider>;
}
