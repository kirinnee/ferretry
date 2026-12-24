/**
 * What an owner reads of a hold on a program passes the kernel masking first. This file is also the masking-walk place of
 * held-for-agents.ts: a key-shaped value planted in a program line never reaches the sentence.
 */
import { describe, expect, test } from 'bun:test';
import { heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';

/** Fake only: shaped like a key, never one. */
const FAKE_KEY =
  'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const defSaying = (words: string, plain: string) => ({ heldForAgents: () => [{ words, plain }] });

describe('what an owner reads of a hold passes the kernel’s own masking first', () => {
  test('words that carry nothing a rule hides are shown as the rule wrote them', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying('a new MCP server will start `npx -y some-package`', 'a new MCP server that starts the program `npx`'),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toBe('a new MCP server will start `npx -y some-package`');
  });

  test('words a rule will not clear are replaced by the program and the file, and the value is never repeated', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying(
        `a new MCP server will start \`tool --key ${FAKE_KEY}\``,
        'a new MCP server that starts the program `tool`',
      ),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toContain('a new MCP server that starts the program `tool`');
    expect(sentence).toBe('a new MCP server that starts the program `tool` (file mcp/x.yaml)');
    expect(sentence).toContain('mcp/x.yaml');
    expect(sentence).not.toContain(FAKE_KEY);
    expect(sentence).not.toContain('--key');
  });

  test('plain words that are not clear either fall back to the file alone', () => {
    const [sentence] = heldForAgentsSentences(defSaying(FAKE_KEY, FAKE_KEY), 'mcp/x.yaml', undefined, {});
    expect(sentence).toContain('mcp/x.yaml');
    expect(sentence).toBe('A program or address in mcp/x.yaml could not be shown safely; see the file.');
    expect(sentence).not.toContain(FAKE_KEY);
  });

  test('a rule that throws holds the edit in plain words, never unjudged', () => {
    const [sentence] = heldForAgentsSentences(
      {
        heldForAgents: () => {
          throw new Error('boom');
        },
      },
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toBe('This change could not be checked, so it waits for the owner.');
  });

  test('a def with no rule says nothing', () => {
    expect(heldForAgentsSentences({}, 'mcp/x.yaml', undefined, {})).toEqual([]);
  });
});
