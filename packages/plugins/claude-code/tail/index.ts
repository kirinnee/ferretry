import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { createClaudeTranslator } from './lib/translator.ts';

export { createClaudeTranslator } from './lib/translator.ts';

/** Claude Code's `tail` half: its translator, and the channels it is sent through: the MCP server's push first, typing second. */
export const claudeTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'claude-code',
  translator: createClaudeTranslator(),
  channels: ['mcp-channel', 'typed'],
  // Claude Code's own sign-in on Linux; a machine that keeps it elsewhere (a keychain) reads as not signed in.
  hostSignIn: { directory: '.claude', directoryVariable: 'CLAUDE_CONFIG_DIR', file: '.credentials.json' },
};
