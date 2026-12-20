import { describe, it } from 'bun:test';
import type { SessionState } from '../../../../../daemon/lib/protocol/session.ts';
import should from 'should';
import { observerFactsOf, turnPaneEvidenceOf } from '../../../../../daemon/lib/session/observer/index.ts';
import type { PaneParsers, PaneState } from '../../../../../daemon/lib/session/peers/tmux.ts';

/**
 * The pure halves of the session observer: what the main thread tells the observer, and how a frame reads as turn evidence.
 */

describe('observerFactsOf', () => {
  it('should keep the turn fields and the question fields, and nothing else', () => {
    // Arrange
    const input = {
      id: 'a',
      status: 'running',
      turn: 2,
      turnState: 'working',
      lastAnsweredQuestionToolUseId: 'tool-1',
      needsHuman: 'look at this',
      needsHumanKind: 'structured-answer-released',
      observedModel: 'claude-opus-5-5',
      observedModelAt: '2026-10-22T08:00:00.000Z',
      observedReasoningEffort: 'high',
      observedFast: false,
      contextTokens: 118_000,
      contextAt: '2026-10-22T08:00:01.000Z',
      contextWindow: 1_000_000,
      reason: 'not a fact the observer is told',
    } as unknown as SessionState;

    // Act
    const actual = observerFactsOf(input);

    // Assert
    should(actual).deepEqual({
      status: 'running',
      turn: 2,
      turnState: 'working',
      lastAnsweredQuestionToolUseId: 'tool-1',
      needsHuman: 'look at this',
      needsHumanKind: 'structured-answer-released',
      observedModel: 'claude-opus-5-5',
      observedModelAt: '2026-10-22T08:00:00.000Z',
      observedReasoningEffort: 'high',
      observedFast: false,
      contextTokens: 118_000,
      contextAt: '2026-10-22T08:00:01.000Z',
      contextWindow: 1_000_000,
    });
    should(observerFactsOf({ id: 'a', status: 'running', turn: 1 } as SessionState)).deepEqual({
      status: 'running',
      turn: 1,
    });
  });
});

describe('turnPaneEvidenceOf', () => {
  const pane = (visible: string, promptReady: boolean): PaneState =>
    ({ alive: true, dead: false, promptReady, history: '', visible }) as PaneState;
  const working = '✽ Pontificating… (3s · ↓ 1.2k tokens · esc to interrupt)';
  const permission = ' Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently';
  /**
   * The pane parsers are the terminals plugin's, and how they read a real frame is tested there. These read the
   * two frames below as those parsers do: the working line as live work, the proceed prompt as a permission prompt
   * with no request parsed out of it. What is Ferrets' is how a frame's readings become turn evidence.
   */
  const parsers: PaneParsers = {
    parsePermissionPrompt: () => undefined,
    paneActiveWork: visible => (visible === working ? 'status' : undefined),
    paneShowsPermissionPrompt: visible => visible === permission,
    paneBlockingPrompt: () => undefined,
    idlePromptShown: () => false,
    parseHarnessDialog: () => undefined,
  };

  it('should read a working line, an idle prompt and a permission prompt', () => {
    // Act
    const busy = turnPaneEvidenceOf(pane(working, false), parsers);
    const idle = turnPaneEvidenceOf(pane('│ > ', true), parsers);
    const asking = turnPaneEvidenceOf(pane(permission, false), parsers);

    // Assert
    should(busy.working).be.true();
    should(idle).containEql({ working: false, atPrompt: true, permission: false });
    should(asking.permission).be.true();
  });
});
