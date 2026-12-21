import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { opencodeChannels } from './channel.ts';
import { createOpenCodeTranslator } from './lib/translator.ts';

export { createOpenCodeTranslator } from './lib/translator.ts';
export { readPlan, type ReadPlan } from './lib/cursor.ts';
export type { OpenCodeRow } from './lib/rows.ts';

/** OpenCode's `tail` half: its translator and the channels a send can take. Not wired into the daemon yet (that is the Tail host's). */
export const opencodeTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'opencode',
  translator: createOpenCodeTranslator(),
  channels: opencodeChannels,
};
