import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { kiroChannels } from './channel.ts';
import { createKiroTranslator } from './lib/translator.ts';

export { createKiroTranslator } from './lib/translator.ts';

/** Kiro's `tail` half: its translator and nothing else. Not wired into the daemon yet (that is the Tail host's). */
export const kiroTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'kiro',
  translator: createKiroTranslator(),
  channels: kiroChannels,
};
