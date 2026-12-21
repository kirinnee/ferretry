import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { copilotChannels } from './channel.ts';
import { createCopilotTranslator } from './lib/translator.ts';

export { createCopilotTranslator } from './lib/translator.ts';

/** Copilot's `tail` half: its translator and the channels a send can take. Not wired into the daemon yet (that is the Tail host's). */
export const copilotTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'copilot',
  translator: createCopilotTranslator(),
  channels: copilotChannels,
};
