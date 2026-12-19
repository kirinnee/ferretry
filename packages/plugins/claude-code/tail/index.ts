import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { createClaudeTranslator } from './lib/translator.ts';

export { createClaudeTranslator } from './lib/translator.ts';

/** Claude Code's `tail` half: its translator and nothing else. Not wired into the daemon yet (that is the Tail host's). */
export const claudeTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'claude-code',
  translator: createClaudeTranslator(),
};
