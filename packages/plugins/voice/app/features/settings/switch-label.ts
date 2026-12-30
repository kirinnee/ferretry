import type { VoiceRuntime } from '../../../contract/index.ts';

/**
 * The button that fetches another engine. On the slow voice the engine it fetches IS the fast voice; on the fast voice the only thing
 * left to fetch is the engine the person picked, so "fast voice" would not be true of it.
 */
export const switchLabel = (running: VoiceRuntime['kind'], bytes: string): string =>
  `Switch to the ${running === 'wasm' ? 'fast' : 'picked'} voice (${bytes})`;
