/**
 * THE TASKS TAB, WIRED: `BoardSideTab` plus the view the reader picked (kept on this device; Cards until one is).
 *
 * It is READ-ONLY: no lane menu, no drag, no Done / Not good / Reopen — the board moves its own tasks and the owner
 * answers in the agenda. A task opens as a tab of its own beside this one, or as a page on a phone (`navigateTo`): nothing is ever laid
 * over the list or the chat. Drawn small in the side column, or at page density when `expanded`.
 */

import { type ReactElement, useSyncExternalStore } from 'react';
import type { BoardChat } from '../lib/board-chat.ts';
import { boardSideView } from '../lib/board-side-view.ts';
import type { FerretScope } from '../lib/machine.ts';
import { BoardSideTab } from './board-side-tab.tsx';

export interface ChatTasksProps {
  readonly chat: BoardChat;
  readonly scope: FerretScope;
  readonly callsigns: ReadonlyMap<string, string>;
  readonly now: number;
  /** "Show private" on or off (`chat.agents` is its current value). */
  readonly onAgents: (agents: boolean) => void;
  /** The tab fills the chat, at page density; the button then collapses it. */
  readonly expanded?: boolean;
  /** Expands the tab to the chat, or collapses it back; absent: the tab has no such button. */
  readonly onExpand?: () => void;
}

const subscribeView = (listener: () => void): (() => void) => boardSideView.subscribe(listener);
const readView = () => boardSideView.snapshot();

export function ChatTasks({ expanded = false, ...rest }: ChatTasksProps): ReactElement {
  const view = useSyncExternalStore(subscribeView, readView, readView);
  return (
    <BoardSideTab
      {...rest}
      density={expanded ? 'page' : 'side'}
      onView={next => boardSideView.set(next)}
      view={view}
    />
  );
}
