import type { ChannelKind, FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { codexChannels } from './channel.ts';
import { createCodexTranslator } from './lib/translator.ts';

export { createCodexTranslator } from './lib/translator.ts';

/** Codex's Tail half: durable rollout records and remote delivery over its existing app-server route, then typing. */
export const codexTailImplementation: FerretTailImplementation & { readonly channels: readonly ChannelKind[] } = {
  half: 'tail',
  plugin: 'codex',
  translator: createCodexTranslator(),
  channels: codexChannels,
};
