/**
 * THE AGENT PROCESS FACTS of a ferret with no terminal pane (its agent runs on the ACP runner, like dsh): what the side
 * column's Agent process card says, built from what the chat has already read — never a second read.
 *
 * A ferret the chat could not read claims nothing (no card facts), and a turn a daemon restart cut off is said only while no
 * turn is working: the runner's sentence names a turn that is not.
 */

import type { AgentProcessFacts } from '@ferretry/app';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import { type ChatSession, isUnread } from './chat-session.ts';
import { interruptedSentence } from '../transcript/live-counter.ts';

/** Whether the ferret has no pane: its agent is a process the daemon speaks to, so Console, Processes and attach do not apply. */
export const isPaneless = (session: ChatSession): boolean => session.agentProcess !== undefined;

const stateOf = (session: ChatSession): AgentProcessFacts['state'] | undefined => {
  switch (session.state.status) {
    case 'starting':
      return 'starting';
    case 'running':
      return session.state.turnState === 'working' ? 'working' : 'idle';
    case 'stopped':
    case 'completed':
      return 'stopped';
    default:
      return undefined;
  }
};

/** What the card says, or nothing for a ferret that has a pane or one the chat has not read. */
export function agentProcessFacts(
  session: ChatSession,
  live: FerretLiveActivity | null,
): AgentProcessFacts | undefined {
  if (session.agentProcess === undefined || isUnread(session)) return undefined;
  const state = stateOf(session);
  if (state === undefined) return undefined;
  // A live ferret's own turn date; a stopped or completed one keeps the last it had, so the card never goes back to "No turn yet".
  const lastTurnAt = session.state.turnStateAt ?? session.agentProcess.lastTurnAt;
  const cut = state === 'working' ? null : interruptedSentence(live);
  return {
    state,
    startedAt: session.agentProcess.startedAt,
    ...(lastTurnAt === undefined ? {} : { lastTurnAt }),
    ...(cut === null ? {} : { interrupted: cut }),
  };
}
