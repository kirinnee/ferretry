/**
 * What the memory line of a voice row says, and which engine it speaks for. The line follows the engine that REALLY runs (the view's
 * `runtime`), measured on this machine when the install proved it, never the engine the picker would choose: the fast and the built-in
 * engine need different memory, and the figures of one are false for the other.
 */
import type { ReplyVoiceView, VoiceEngineView } from '../../../contract/index.ts';

/** Memory as people read it: whole mebibytes, with the thousands separated. */
const mebibytes = (memoryMb: number): string => `${Math.round(memoryMb).toLocaleString('en-US')} MiB`;

export interface SpeechMemory {
  /** What the figure belongs to, for the row's data attribute: the model picked for Google's engine, or the engine that runs. */
  readonly of: 'default' | 'small' | 'measured' | 'unknown';
  /** The words after "Installing downloads N MB once, and". */
  readonly words: string;
}

/**
 * Google's engine: the figures of the model that is picked (its own measurement). The fast or the built-in engine that runs: what
 * the install measured on this machine, and no figure at all until it has. Not installed yet: the plan is Google's when the machine
 * can run it (a choice is offered), and nobody's figure otherwise.
 */
export function speechMemory(view: VoiceEngineView): SpeechMemory {
  const runs = view.state === 'ready' ? view.runtime?.kind : undefined;
  if (runs === 'native' || runs === 'wasm') {
    return view.selfTest === undefined
      ? { of: 'unknown', words: 'uses memory' }
      : { of: 'measured', words: `used about ${mebibytes(view.selfTest.memoryMb)} of memory when it was last tested` };
  }
  // Installing or failed, the plan is the daemon's to choose and the page cannot tell it: only a machine that offers the Google models
  // (its plan) and is neither installing nor failed states Google's figures; any other state states none.
  if (runs === undefined && (view.state === 'installing' || view.state === 'failed' || view.choice === undefined))
    return { of: 'unknown', words: 'uses memory' };
  return view.choice?.selected === 'google-small'
    ? {
        of: 'small',
        words:
          'its transcriber measured about 440 MiB of memory (voice detection runs beside it and is not in that figure)',
      }
    : { of: 'default', words: 'uses up to about 1.8 GB of memory' };
}

/** The reply voice: what its last test measured, else the estimate the voice was sized by. */
export function replyMemory(view: ReplyVoiceView): string {
  return view.state === 'ready' && view.selfTest !== undefined
    ? `used about ${mebibytes(view.selfTest.memoryMb)} of memory when it was last tested`
    : 'uses up to about 0.8 GB of memory';
}
