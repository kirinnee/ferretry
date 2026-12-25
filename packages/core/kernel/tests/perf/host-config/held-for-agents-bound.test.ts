/**
 * The SPEED half of `../../unit/host-config/held-for-agents.test.ts`: a held sentence is judged in bounded time whatever a file
 * holds, because an environment name of an MCP server has no length of its own (adara, PR 4663). A name of 20,000 letters, a
 * very long command and a long run of one credential word all answer well under a second, and fall back to the program and
 * the file.
 */
import { describe, expect, test } from 'bun:test';
import { heldForAgentsSentences, hideCredentialValues } from '../../../host/config/held-for-agents.ts';

const defSaying = (words: string) => ({
  heldForAgents: () => [{ words, plain: 'a new MCP server that starts a program' }],
});

describe('a held sentence is judged in bounded time', () => {
  for (const [name, text] of [
    ['a name of twenty thousand letters', 'key'.repeat(7000)],
    ['a run of one credential word', 'token='.repeat(4000)],
    ['a very long command', `run ${'--flag value '.repeat(5000)}`],
  ] as const) {
    test(`${name} answers in under 250 ms`, () => {
      const started = performance.now();
      const [sentence] = heldForAgentsSentences(
        defSaying(`a new MCP server will start “tool” with ${text} set in its environment`),
        'mcp/x.yaml',
        undefined,
        {},
      );
      hideCredentialValues(text);
      expect(performance.now() - started).toBeLessThan(250);
      expect(sentence).toContain('mcp/x.yaml');
    });
  }
});
