import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { createAntigravityTranslator } from './lib/translator.ts';

export { AgyEventSchema, type AgyEvent } from './lib/events.ts';
export { RunSchema, foldFrame, freshFrames, promptKey, type Frame, type FrameState } from './lib/frames.ts';
export { createAntigravityTranslator } from './lib/translator.ts';

/** Antigravity's `tail` half: its translator and nothing else. Not wired into the daemon yet (that is the Tail host's). */
export const antigravityTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'antigravity',
  translator: createAntigravityTranslator(),
};
