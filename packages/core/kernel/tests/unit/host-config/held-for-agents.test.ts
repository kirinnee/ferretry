/**
 * What an owner reads of a hold on a program passes the kernel masking first. This file is also the masking-walk place of
 * held-for-agents.ts: a key-shaped value planted in a program line never reaches the sentence.
 */
import { describe, expect, test } from 'bun:test';
import { heldForAgentsSentences, hideCredentialValues } from '../../../host/config/held-for-agents.ts';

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
        `a new MCP server will start “tool --key ${FAKE_KEY}”`,
        'a new MCP server that starts the program `tool`',
      ),
      'mcp/x.yaml',
      undefined,
      {},
    );
    // The value after the credential word `--key` is hidden whatever it looks like and the rest of the command stays.
    expect(sentence).toBe(
      'a new MCP server will start “tool --key ••••” (a value is hidden, the whole command is in the file)',
    );
    expect(sentence).not.toContain(FAKE_KEY);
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

/**
 * A value after a credential word is hidden WHATEVER it looks like (catlin and dominik, PR 4663): the shared rule goes by a
 * value's length and look, so 16 to 28 mixed characters, a long hex run, a UUID or a kebab word after `Bearer` stood whole.
 * And the other side: a value is hidden only when it is plain key letters, so a command can never pass for a key.
 */
describe('a value after a credential word is hidden, and only a plain key is hidden as one', () => {
  const keyOf = (length: number): string =>
    ['aB3dE5', 'gH7jK9', 'mN1pQ3', 'sT5vW7', 'yZ2bD4', 'fG6hJ8', 'kL0'].join('').slice(0, length);
  const HEX = ['a1b2c3d4', 'e5f60718', '293a4b5c', '6d7e8f90', '12345678'].join('');
  const UUID = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
  const KEBAB = ['made', 'up', 'key', 'with', 'many', 'words', 'here'].join('-');
  const values = [keyOf(8), keyOf(20), keyOf(40), HEX, UUID, KEBAB];
  const rows: readonly (readonly [string, (value: string) => string])[] = [
    ['Authorization Bearer', value => `curl -H "Authorization: Bearer ${value}" https://x.example/`],
    ['Authorization Basic', value => `curl -H "Authorization: Basic ${value}" https://x.example/`],
    ['Authorization alone', value => `curl -H "Authorization: ${value}" https://x.example/`],
    ['X-Api-Key', value => `curl -H "X-Api-Key: ${value}" https://x.example/`],
    ['--header form', value => `curl --header "X-Api-Key: ${value}" https://x.example/`],
    ['a token in an address', value => `curl "https://x.example/?token=${value}"`],
    ['-u name:key', value => `curl -u someone:${value} https://x.example/`],
    ['NAME_TOKEN= before a command', value => `MY_SERVICE_TOKEN=${value} run-it`],
    ['_KEY= before a command', value => `MY_SERVICE_KEY=${value} run-it`],
    ['_SECRET= and _PASSWORD=', value => `A_SECRET=${value} B_PASSWORD=${value} run-it`],
    ['--token=', value => `tool --token=${value}`],
    ['--token and a space', value => `tool --token ${value}`],
    ['--api-key and a space', value => `tool --api-key ${value}`],
    ['password: in a text', value => `tool password: ${value}`],
    ['quoted value', value => `tool --token "${value}"`],
    ['MCP args', value => `npx -y notes-helper --token ${value} --port 4000`],
  ];
  for (const [name, make] of rows) {
    for (const value of values) {
      test(`${name}: ${String(value.length)} characters are hidden, the program and the rest stay`, () => {
        const [sentence] = heldForAgentsSentences(
          defSaying(
            `a new MCP server will start “${make(value)}” in ferrets that use it`,
            'a new MCP server that starts a program',
          ),
          'mcp/x.yaml',
          undefined,
          {},
        );
        expect(sentence).not.toContain(value);
        expect(sentence).toContain('••••');
        expect(sentence).toContain('a value is hidden, the whole command is in the file');
        expect(sentence).toContain('in ferrets that use it');
      });
    }
  }

  const TRICKS = [
    'TOKEN=$(rm${IFS}-rf${IFS}x) run-it',
    'tool --token \`id\`',
    'tool --token=abc;rm -rf x',
    'tool --token abc|sh',
    'tool --token abc&& sh',
    'curl -H "Authorization: Bearer $(cat /etc/x)"',
    'A_KEY=${SECRET_VALUE} run-it',
  ];
  for (const trick of TRICKS) {
    test(`a command in the place of a key is NOT passed off as one: ${trick}`, () => {
      const [sentence] = heldForAgentsSentences(
        defSaying(
          `a new MCP server will start “${trick}” in ferrets that use it`,
          'a new MCP server that starts a program',
        ),
        'mcp/x.yaml',
        undefined,
        {},
      );
      expect(sentence).not.toContain('••••');
      expect(sentence).toBe(
        'a new MCP server that starts a program (could not be shown safely; see the file mcp/x.yaml)',
      );
    });
  }

  test('a command with no credential word is left as it is', () => {
    expect(hideCredentialValues('tool --port 4000 --name notes')).toEqual({
      text: 'tool --port 4000 --name notes',
      hidden: false,
    });
  });

  test('the scheme word itself stays, only what follows is hidden', () => {
    expect(hideCredentialValues('Authorization: Bearer abcDEF123456')).toEqual({
      text: 'Authorization: Bearer ••••',
      hidden: true,
    });
  });
});
