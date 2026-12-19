import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { createCodexTranslator } from './lib/translator.ts';

export { createCodexTranslator } from './lib/translator.ts';

/** Codex's `tail` half for a typed Codex: its rollout translator and nothing else. Not wired into the daemon yet (that is the Tail host's). */
export const codexTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'codex',
  translator: createCodexTranslator(),
};
