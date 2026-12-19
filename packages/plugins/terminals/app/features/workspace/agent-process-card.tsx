/**
 * THE AGENT PROCESS CARD: what a ferret with no terminal pane shows where the Console would be.
 *
 * A dsh ferret is one agent process the daemon speaks to over a pipe (the ACP runner): there is no tmux pane, so there is no
 * screen to show, no keys to send and no process list to read. This says that plainly, then what the daemon knows — the process's
 * state, when it started, its last turn — and, out loud, a turn a daemon restart cut off. The facts come from the chat (the
 * `agentProcess` prop of the panel); nothing here reads a daemon, and nothing here is a pane.
 */

import type { AgentProcessFacts } from '@ferretry/app';
import { createElement, type ReactNode } from 'react';

const STATE_WORDS: Readonly<Record<AgentProcessFacts['state'], string>> = {
  starting: 'Starting',
  working: 'Working on a turn',
  idle: 'Waiting for your next message',
  stopped: 'Stopped',
};
const STATES = Object.keys(STATE_WORDS);

/** The facts the chat handed this panel, or nothing when it handed none (a tmux ferret: the Console is drawn). */
export function agentProcessOf(props: unknown): AgentProcessFacts | undefined {
  if (typeof props !== 'object' || props === null) return undefined;
  const facts = (props as { readonly agentProcess?: unknown }).agentProcess;
  if (typeof facts !== 'object' || facts === null) return undefined;
  const { state, startedAt, lastTurnAt, interrupted } = facts as Record<string, unknown>;
  if (typeof state !== 'string' || !STATES.includes(state)) return undefined;
  return {
    state: state as AgentProcessFacts['state'],
    ...(typeof startedAt === 'string' ? { startedAt } : {}),
    ...(typeof lastTurnAt === 'string' ? { lastTurnAt } : {}),
    ...(typeof interrupted === 'string' && interrupted !== '' ? { interrupted } : {}),
  };
}

const when = (iso: string): ReactNode =>
  createElement(
    'time',
    { dateTime: iso },
    new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
  );

const row = (name: string, label: string, value: ReactNode): ReactNode =>
  createElement(
    'div',
    { key: name, className: 'flex min-w-0 items-baseline justify-between gap-3', 'data-agent-process-row': name },
    createElement('dt', { className: 'text-muted' }, label),
    createElement('dd', { className: 'm-0 min-w-0 text-right' }, value),
  );

export function AgentProcessCard({ facts }: { readonly facts: AgentProcessFacts }) {
  return createElement(
    'section',
    {
      'aria-label': 'Agent process',
      className: 'flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 text-ui',
      'data-agent-process': '',
    },
    createElement(
      'p',
      { key: 'about', className: 'm-0 text-muted' },
      'This ferret runs as an agent process, not in a terminal. There is no screen to show and no keys to send: Chat is the way to talk to it.',
    ),
    createElement(
      'dl',
      { key: 'facts', className: 'm-0 flex flex-col gap-2' },
      row('state', 'State', STATE_WORDS[facts.state]),
      row('started', 'Started', facts.startedAt === undefined ? 'Not recorded' : when(facts.startedAt)),
      row('last-turn', 'Last turn', facts.lastTurnAt === undefined ? 'No turn yet' : when(facts.lastTurnAt)),
    ),
    facts.interrupted === undefined
      ? null
      : createElement(
          'p',
          { key: 'cut', className: 'm-0 font-medium', 'data-agent-process-interrupted': '', role: 'status' },
          facts.interrupted,
        ),
  );
}
