import type { SessionMoveError } from '../../runtime/mounts/session-move.ts';

/**
 * The sentence a refused restart-with-a-new-model is answered with. A smaller window is said in the person's words with the way
 * out (the command line's own "re-run with a flag" is no way out here); any other refusal keeps the gate's own sentence.
 */
export function restartWords(error: SessionMoveError, model: string | undefined): string {
  if (error.failure !== 'context_downgrade') return error.message;
  const named = model ?? 'that model';
  const down = error.data?.downgrade;
  return down === undefined
    ? `Ferretry cannot tell whether ${named} can hold this whole chat, so the model was not changed. Choose a model whose size it knows, or start a new ferret on ${named}.`
    : `${named} holds ${down.targetWindow.toLocaleString('en-US')} tokens, the model this chat runs on holds ${down.currentWindow.toLocaleString('en-US')}. Part of a long chat could be cut off, so nothing was changed. Choose a model with a larger window, or start a new ferret on ${named}.`;
}
