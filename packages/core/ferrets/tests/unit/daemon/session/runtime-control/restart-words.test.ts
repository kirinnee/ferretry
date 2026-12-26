import { describe, expect, it } from 'bun:test';
import { SessionMoveError } from '../../../../../daemon/lib/runtime/mounts/session-move.ts';
import { restartWords } from '../../../../../daemon/lib/session/runtime-control/restart-words.ts';

/** The sentence a person reads when the restart that carries a model change is refused. */
describe('the words of a refused restart', () => {
  it('says a smaller window with both sizes and a way out, and names no command-line flag', () => {
    const error = new SessionMoveError(
      'context_downgrade',
      'the target serves x. Re-run with --allow-context-downgrade to accept that.',
      {
        downgrade: { model: 'gamma', targetWindow: 32_000, currentWindow: 120_000 },
      },
    );
    const words = restartWords(error, 'gamma');
    expect(words).toBe(
      'gamma holds 32,000 tokens, the model this chat runs on holds 120,000. Part of a long chat could be cut off, so nothing was changed. Choose a model with a larger window, or start a new ferret on gamma.',
    );
    expect(words).not.toContain('--');
  });

  it('says an unknown window as unknown, with the way out', () => {
    const error = new SessionMoveError(
      'context_downgrade',
      'the target window is unknown. Re-run with --allow-context-downgrade.',
    );
    expect(restartWords(error, 'gamma')).toBe(
      'Ferretry cannot tell whether gamma can hold this whole chat, so the model was not changed. Choose a model whose size it knows, or start a new ferret on gamma.',
    );
  });

  it('keeps the gate’s own sentence for any other refusal', () => {
    expect(restartWords(new SessionMoveError('refused', 'a tool call is open'), 'gamma')).toBe('a tool call is open');
  });
});
