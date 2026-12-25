/**
 * ONE ROW OVER EVERY LEAF of what is held (yasmina, adara, dominik): an MCP server by command, an MCP server by address, and
 * hooks of every kind. The walker (`leaf-walk.ts`) is shared; this file says only how a sentence is made and what is harmless.
 */
import { describe, expect, test } from 'bun:test';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';
import { hooksItemAgentHeld } from '../../../../../plugins/claude-code/contract/agent-hold.ts';
import { HooksItemSchema } from '../../../../../plugins/claude-code/contract/wire.ts';
import { mcpItemAgentHeld } from '../../../../../plugins/mcp/contract/agent-hold.ts';
import { McpItemSchema } from '../../../../../plugins/mcp/contract/wire.ts';
import { type Path, walkLeaves } from './leaf-walk.ts';

const sentencesWith =
  (held: (before: never, after: never) => readonly { readonly words: string; readonly plain: string }[]) =>
  (before: unknown, after: unknown): readonly string[] =>
    heldForAgentsSentences({ heldForAgents: (b, a) => held(b as never, a as never) }, 'file.yaml', before, after);

const mcpSentences = sentencesWith(mcpItemAgentHeld as never);
const hookSentences = sentencesWith(hooksItemAgentHeld as never);

const MCP_COMMAND = {
  command: 'npx',
  args: ['-y', 'notes-helper', '--port', '4000'],
  env: { NODE_ENV: 'production', NOTES_REGION: 'eu', NODE_OPTIONS: '--max-old-space-size=512' },
  everywhere: true,
  pinned: true,
  harness: 'claude-code',
  clonedFrom: 'notes-helper',
  clonedFromDaemon: 'other-machine',
  clonedFromKey: 'notes',
};
const MCP_ADDRESS = {
  url: 'https://tools.example.org/s/team-notes/mcp',
  auth: 'oauth',
  oauth: { clientId: 'notes-client', callbackPort: 4010 },
  installedFrom: { catalog: 'public-notes', pin: 'v1' },
};
const HOOKS = {
  description: 'team guards',
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [
          {
            type: 'command',
            command: './check.sh',
            args: ['--fast', '--strict'],
            timeout: 30,
            statusMessage: 'checking',
          },
          { type: 'command', command: './log.sh' },
        ],
      },
      { matcher: 'Edit', hooks: [{ type: 'command', command: './lint.sh' }] },
    ],
    Stop: [{ type: 'http', url: 'https://hooks.example.org/notify', headers: { 'X-Team': 'notes' } }],
    Notification: [{ type: 'agent', prompt: 'summarise the run', model: 'small' }],
    SessionStart: [{ type: 'command', command: 'echo', shell: '/bin/sh', env: { GREETING: 'hello' } }],
  },
};

/** Keys no program, address or environment hangs on: left out of the sentence on purpose. The value is checked too. */
const PLAIN_TEXT = /^[\w .-]{1,64}$/u;
const MCP_HARMLESS: Readonly<Record<string, (value: unknown) => boolean>> = {
  everywhere: value => value === true,
  pinned: value => value === true,
  auth: value => value === 'oauth',
  harness: value => typeof value === 'string' && PLAIN_TEXT.test(value),
  clonedFrom: value => typeof value === 'string' && PLAIN_TEXT.test(value),
  clonedFromDaemon: value => typeof value === 'string' && PLAIN_TEXT.test(value),
  clonedFromKey: value => typeof value === 'string' && PLAIN_TEXT.test(value),
  installedFrom: value => typeof value === 'string' && PLAIN_TEXT.test(value),
};
const mcpHarmless = (path: Path, value: unknown): boolean =>
  path.length <= 2 && MCP_HARMLESS[String(path[0])]?.(value) === true;
const hookHarmless = (path: Path, value: unknown): boolean =>
  (path[path.length - 1] === 'statusMessage' && typeof value === 'string' && PLAIN_TEXT.test(value)) ||
  (path.length === 1 && path[0] === 'description' && typeof value === 'string' && PLAIN_TEXT.test(value));

describe('every leaf of an MCP server by command', () => {
  walkLeaves({
    name: 'MCP by command',
    example: MCP_COMMAND,
    sentences: mcpSentences,
    hidesKeyNamed: true,
    harmless: mcpHarmless,
    removalPasses: true,
    takes: after => McpItemSchema.safeParse(after).success,
  });
});
describe('every leaf of an MCP server by address', () => {
  walkLeaves({
    name: 'MCP by address',
    example: MCP_ADDRESS,
    sentences: mcpSentences,
    harmless: mcpHarmless,
    removalPasses: true,
    takes: after => McpItemSchema.safeParse(after).success,
  });
});
describe('every leaf of hooks of every kind', () => {
  walkLeaves({
    name: 'hooks',
    example: HOOKS,
    sentences: hookSentences,
    hidesKeyNamed: true,
    harmless: hookHarmless,
    takes: after => HooksItemSchema.safeParse(after).success,
  });
});

describe('the examples do not grow old', () => {
  test('the two MCP examples hold every key the schema knows', () => {
    const held = new Set([...Object.keys(MCP_COMMAND), ...Object.keys(MCP_ADDRESS)]);
    expect(Object.keys(McpItemSchema.shape).filter(key => !held.has(key))).toEqual([]);
  });
  test('the hooks example holds every key the schema knows', () => {
    const held = new Set(Object.keys(HOOKS));
    expect(Object.keys(HooksItemSchema.shape).filter(key => !held.has(key))).toEqual([]);
  });
});

describe('ordinary servers keep their Allow beside their environment and address', () => {
  const ORDINARY = [
    { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], env: { NODE_ENV: 'production' } },
    {
      command: 'node',
      args: ['/home/user/mcp/build/index.js'],
      env: { NODE_ENV: 'production', LOG_LEVEL: 'info', PORT: '4000' },
    },
    { command: 'uvx', args: ['mcp-server-fetch'], env: { PYTHONUNBUFFERED: '1' } },
    { command: 'npx', args: ['-y', 'notes-helper'], env: { NOTES_TOKEN: '${secret:NOTES}' } },
    { url: 'https://mcp.example.com/sse' },
    { url: 'https://tools.example.org/v1/mcp' },
  ];
  ORDINARY.forEach((item, index) => {
    test(`ordinary server ${String(index + 1)} still can be allowed`, () => {
      const [sentence] = mcpSentences(undefined, item);
      expect(cannotBeAllowed(sentence ?? '')).toBe(false);
    });
  });
});

describe('what the app hides of a file stands on no card (the whole mask, one for the page and the card)', () => {
  const V = 'kettle-sofa';
  const noAllow = (sentence: string | undefined): void => expect(cannotBeAllowed(sentence ?? '')).toBe(true);
  const url = `postgres://me:${V}@h.example/db`;
  const server = (env: Record<string, string>) => ({ command: 'npx', args: ['-y', 'notes-helper'], env });
  test('a password inside an address in an ordinary environment: not on the card, new or old, and no Allow', () => {
    const [added] = mcpSentences(undefined, server({ DATABASE_URL: url }));
    expect(added).not.toContain(V);
    noAllow(added);
    const [changed] = mcpSentences(server({ DATABASE_URL: url }), server({ DATABASE_URL: 'other-plain-word' }));
    expect(changed).not.toContain(V);
    noAllow(changed);
  });
  const hookWith = (extra: Record<string, unknown>, timeout?: number) => ({
    hooks: {
      Stop: [
        {
          hooks: [
            { type: 'command', command: 'tool', args: ['--api-key', V], ...extra },
            ...(timeout === undefined ? [] : [{ type: 'command', command: 'second', timeout }]),
          ],
        },
      ],
    },
  });
  test.each([
    ['a hook with an environment', hookWith({ env: { GREETING: 'hello' } })],
    ['a group with a timeout', hookWith({}, 30)],
  ])('a flag and its word in %s: not on the card, new or old, and no Allow', (_name, item) => {
    const [added] = hookSentences(undefined, item);
    expect(added).not.toContain(V);
    noAllow(added);
    const [changed] = hookSentences(item, { hooks: {} });
    expect(changed ?? '').not.toContain(V);
  });
  test('a value across the cut stands on the card in no part: no three letters of it, in a command and in a list', () => {
    const key = ['zxqvbnm', 'lkjhgfd', 'saPOIU', 'YTREWQ', '012345', '6789'].join('');
    for (const size of [2000, 2400]) {
      for (const shift of [0, 5, 10, 17]) {
        const pad = 'a'.repeat(size - 1 - 18 + shift - 1);
        const [mcp] = mcpSentences(undefined, { command: 'npx', args: [pad, '--api-key', key] });
        const [hook] = hookSentences(
          { hooks: { Stop: [{ hooks: [{ type: 'command', command: pad, args: ['--api-key', key] }] }] } },
          { hooks: {} },
        );
        for (const sentence of [mcp ?? '', hook ?? '']) {
          for (let at = 0; at + 3 <= key.length; at += 1) expect(sentence).not.toContain(key.slice(at, at + 3));
        }
      }
    }
  });
  test.each([
    ['a curved quote', `pa“ss${V}`],
    ['a blank', `pa ss${V}`],
    ['a plain quote and a backslash', `pa"s\\s${V}`],
  ])('a password with %s in it: not on the card, in args and in env', (_name, secret) => {
    const forms = [
      secret,
      secret.replace(/[“”]/gu, '"'),
      JSON.stringify(secret).slice(1, -1),
      JSON.stringify(secret.replace(/[“”]/gu, '"')).slice(1, -1),
    ];
    for (const item of [
      { command: 'npx', args: ['--api-key', secret] },
      { command: 'npx', env: { MY_TOKEN: secret } },
    ]) {
      const [sentence] = mcpSentences(undefined, item);
      for (const form of forms) expect(sentence).not.toContain(form);
      expect(sentence).not.toContain(V);
    }
  });
});
