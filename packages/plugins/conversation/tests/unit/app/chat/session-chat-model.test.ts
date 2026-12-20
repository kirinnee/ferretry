import { hasOpenQuestion, PENDING_BADGE } from '../../../../app/chat/session-chat-model.ts';
import { ferretView } from '../../../support/app/ferret-view.ts';

describe('hasOpenQuestion', () => {
  test('believes the daemon’s status', () => {
    expect(hasOpenQuestion(ferretView('s-1', { state: { status: 'awaiting_question' } }))).toBe(true);
  });

  test('believes a pending question the state carried, whatever the status says', () => {
    const view = ferretView('s-1', {
      state: { status: 'running', pendingQuestion: { toolUseId: 't-1', questions: [{ question: 'go?' }] } },
    });
    expect(hasOpenQuestion(view)).toBe(true);
  });

  test('a finished session is never awaiting anything', () => {
    const view = ferretView('s-1', {
      state: { status: 'completed', pendingQuestion: { toolUseId: 't-1', questions: [{ question: 'go?' }] } },
    });
    expect(hasOpenQuestion(view)).toBe(false);
  });

  test('is false for a session and for nothing at all', () => {
    expect(hasOpenQuestion(ferretView('s-1'))).toBe(false);
    expect(hasOpenQuestion(undefined)).toBe(false);
  });
});

describe('PENDING_BADGE', () => {
  test('never claims delivery the daemon cannot see', () => {
    expect(PENDING_BADGE.delivered.label).toBe('accepted — awaiting confirmation');
    expect(PENDING_BADGE.delivered.tone).not.toContain('ok');
    // `queued` keeps its wording: that disposition IS the harness's input queue.
    expect(PENDING_BADGE.queued.label).toBe('queued for next turn');
    expect(PENDING_BADGE.sending.label).toBe('sending');
    expect(PENDING_BADGE.error.label).toBe('failed to send');
  });
});
