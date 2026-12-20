import type { TailImplementation } from '@ferretry/kernel/contract';
import type { Translator } from './translator.ts';

export * from './channel.ts';
export * from './control-wire.ts';
export * from './feed.ts';
export * from './link.ts';
export * from './registers.ts';
export * from './send.ts';
export * from './send-wire.ts';
export * from './translator.ts';
export * from './unified.ts';

/** A plugin's `tail` half: it supplies the Translator for its harness and nothing else. */
export type FerretTailImplementation = TailImplementation<Translator<unknown>>;
