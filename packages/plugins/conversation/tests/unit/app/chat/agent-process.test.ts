import { describe, expect, test } from 'bun:test';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import { agentProcessFacts, isPaneless } from '../../../../app/chat/agent-process.ts';
import { chatPromptOf } from '../../../../app/chat/chat-prompt.ts';
import { chatSessionOf, unreadChatSession } from '../../../../app/chat/chat-session.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

/**
 * WHAT THE AGENT PROCESS CARD IS TOLD, from what the chat already read: the ferret's state in the card's four words, when it
 * started, its last turn, and — while no turn is working — the runner's sentence for a turn a daemon restart cut off.
 */

const CUT = 'the daemon restarted while this turn was running; it was not finished';
const cutLive = (): FerretLiveActivity =>
  ({ sessionId: 'f1', at: '2026-12-02T10:06:00.000Z', interrupted: true, verb: CUT }) as FerretLiveActivity;
const acp = (state: 'starting' | 'working' | 'idle' | 'stopped', extra: Record<string, unknown> = {}) =>
  chatSessionOf(ferretSummary('f1', { runner: 'acp', state, createdAt: '2026-12-02T10:00:00.000Z', ...extra }));

describe('a ferret with no pane', () => {
  test('is the one whose runner is not tmux', () => {
    expect(isPaneless(acp('idle'))).toBe(true);
    expect(isPaneless(chatSessionOf(ferretSummary('f1')))).toBe(false);
    expect(isPaneless(unreadChatSession('f1'))).toBe(false);
  });

  test('says each state in the card’s words, with when it started', () => {
    expect(agentProcessFacts(acp('starting'), null)).toEqual({
      state: 'starting',
      startedAt: '2026-12-02T10:00:00.000Z',
    });
    expect(agentProcessFacts(acp('working'), null)?.state).toBe('working');
    expect(agentProcessFacts(acp('idle'), null)?.state).toBe('idle');
    expect(agentProcessFacts(acp('stopped'), null)?.state).toBe('stopped');
    expect(agentProcessFacts(acp('stopped', { finishedAt: '2026-12-02T10:09:00.000Z' }), null)?.state).toBe('stopped');
  });

  test('says its last turn when the turn watch recorded one', () => {
    const session = {
      ...acp('idle'),
      state: { ...acp('idle').state, turnStateAt: '2026-12-02T10:05:00.000Z' },
    };
    expect(agentProcessFacts(session, null)?.lastTurnAt).toBe('2026-12-02T10:05:00.000Z');
    expect(agentProcessFacts(acp('idle'), null)).not.toHaveProperty('lastTurnAt');
  });

  test('keeps its last turn after the ferret is stopped or completed, never "No turn yet"', () => {
    const at = '2026-12-02T10:05:00.000Z';
    // What the observer leaves after it clears a stopped ferret's turn: the date, with no turn state beside it.
    const live = chatPromptOf({ turnState: 'your-turn', turnStateAt: at });
    const read = chatPromptOf({ turnStateAt: at });
    const through = (state: 'idle' | 'stopped', extra: Record<string, unknown> = {}, prompt = read) =>
      agentProcessFacts(
        chatSessionOf(
          ferretSummary('f1', { runner: 'acp', state, createdAt: '2026-12-02T10:00:00.000Z', ...extra }),
          prompt,
        ),
        null,
      );
    expect(through('idle', {}, live)?.lastTurnAt).toBe(at);
    expect(through('stopped')?.lastTurnAt).toBe(at);
    expect(through('stopped', { finishedAt: '2026-12-02T10:09:00.000Z' })?.lastTurnAt).toBe(at);
    // Nothing was read for it: nothing is claimed, as before.
    expect(agentProcessFacts(acp('stopped'), null)).not.toHaveProperty('lastTurnAt');
    // The stopped ferret's STATE still claims no turn: only the card's own fact carries the date.
    const stopped = chatSessionOf(ferretSummary('f1', { runner: 'acp', state: 'stopped' }), read);
    expect(stopped.state.turnStateAt).toBeUndefined();
  });

  test('says a turn a daemon restart cut off out loud, but not over a turn that is working', () => {
    expect(agentProcessFacts(acp('idle'), cutLive())?.interrupted).toBe(CUT);
    expect(agentProcessFacts(acp('stopped'), cutLive())?.interrupted).toBe(CUT);
    expect(agentProcessFacts(acp('working'), cutLive())).not.toHaveProperty('interrupted');
    expect(agentProcessFacts(acp('idle'), null)).not.toHaveProperty('interrupted');
  });

  test('claims nothing for a tmux ferret, or one the chat could not read', () => {
    expect(agentProcessFacts(chatSessionOf(ferretSummary('f1')), cutLive())).toBeUndefined();
    expect(agentProcessFacts(unreadChatSession('f1'), cutLive())).toBeUndefined();
    const odd = { ...acp('idle'), state: { status: 'unread' as const } };
    expect(agentProcessFacts(odd, null)).toBeUndefined();
    const unnamed = { ...acp('idle'), state: { status: 'something-new' as never } };
    expect(agentProcessFacts(unnamed, null)).toBeUndefined();
  });
});
