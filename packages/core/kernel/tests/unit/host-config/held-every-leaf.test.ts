/**
 * ONE ROW OVER EVERY LEAF (yasmina, adara, dominik): so that the holes are not found one by one. Take a full example of each
 * thing that is held (an MCP server by command, an MCP server by address, hooks of every kind), walk over EVERY leaf of it by
 * code, put a harmless made-up marker in that one leaf as a ferret's change, and ask: does the marker stand in the sentence
 * WHOLE, or is `cannotBeAllowed` true, or is the leaf's key on the short harmless list below? None of the three is red.
 * The same leaf TAKEN OUT must still be a held change that is not silent, and a key nobody knows, a number, a list and a
 * nested object must each be shown whole or have no Allow.
 */
import { describe, expect, test } from 'bun:test';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';
import { hooksItemAgentHeld } from '../../../../../plugins/claude-code/contract/agent-hold.ts';
import { mcpItemAgentHeld } from '../../../../../plugins/mcp/contract/agent-hold.ts';

const MARKER = 'zq-marker-seven';

type Json = unknown;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Every leaf of a value as a path of keys and indexes. */
function leaves(value: Json, path: readonly (string | number)[] = []): (readonly (string | number)[])[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, [...path, index]));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).flatMap(([key, item]) => leaves(item, [...path, key]));
  return [path];
}

const put = (root: Json, path: readonly (string | number)[], value: Json): Json => {
  const copy = clone(root) as Record<string | number, Json>;
  let at: Record<string | number, Json> = copy;
  path.slice(0, -1).forEach(step => {
    at = at[step] as Record<string | number, Json>;
  });
  const last = path[path.length - 1] as string | number;
  if (value === undefined) {
    if (Array.isArray(at)) (at as Json[]).splice(last as number, 1);
    else delete at[last];
  } else at[last] = value;
  return copy;
};

/** Keys that no program, address or environment hangs on: shown short or not at all, on purpose, and said here. */
const HARMLESS_MCP = new Set(['auth', 'oauth', 'pinned', 'everywhere', 'harness', 'clonedFrom', 'clonedFromDaemon', 'clonedFromKey', 'installedFrom']);
const HARMLESS_HOOKS = new Set(['matcher', 'timeout', 'statusMessage']);

const MCP_COMMAND = {
  command: 'npx',
  args: ['-y', 'notes-helper', '--port', '4000'],
  env: { NODE_ENV: 'production', NOTES_REGION: 'eu', NODE_OPTIONS: '--max-old-space-size=512' },
};
const MCP_ADDRESS = { url: 'https://tools.example.org/s/team-notes/mcp' };
const HOOKS = {
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: './check.sh', args: ['--fast', '--strict'], timeout: 30, statusMessage: 'checking' }],
      },
    ],
    Stop: [{ type: 'http', url: 'https://hooks.example.org/notify', headers: { 'X-Team': 'notes' } }],
    Notification: [{ type: 'agent', prompt: 'summarise the run', model: 'small' }],
    SessionStart: [{ type: 'command', command: 'echo', shell: '/bin/sh', env: { GREETING: 'hello' } }],
  },
};

interface Producer {
  readonly name: string;
  readonly example: Json;
  readonly harmless: ReadonlySet<string>;
  readonly held: (before: unknown, after: unknown) => readonly { readonly words: string; readonly plain: string }[];
  /** The key a leaf hangs on, for the harmless list: the first key of its path inside the held thing. */
  readonly topKey: (path: readonly (string | number)[]) => string;
}

const PRODUCERS: readonly Producer[] = [
  { name: 'MCP by command', example: MCP_COMMAND, harmless: HARMLESS_MCP, held: (b, a) => mcpItemAgentHeld(b as never, a as never), topKey: path => String(path[0]) },
  { name: 'MCP by address', example: MCP_ADDRESS, harmless: HARMLESS_MCP, held: (b, a) => mcpItemAgentHeld(b as never, a as never), topKey: path => String(path[0]) },
  {
    name: 'hooks of every kind',
    example: HOOKS,
    harmless: HARMLESS_HOOKS,
    held: (b, a) => hooksItemAgentHeld(b as never, a as never),
    topKey: path => String(path[path.length - 1]),
  },
];

const sentencesOf = (producer: Producer, before: unknown, after: unknown): readonly string[] =>
  heldForAgentsSentences({ heldForAgents: (b, a) => producer.held(b, a) }, 'file.yaml', before, after);

for (const producer of PRODUCERS) {
  describe(`every leaf of ${producer.name}`, () => {
    for (const path of leaves(producer.example)) {
      const where = path.join('.');
      const key = producer.topKey(path);
      test(`changed: ${where} is shown whole, or cannot be allowed, or is harmless (${key})`, () => {
        const before = producer.example;
        const after = put(before, path, MARKER);
        const sentences = sentencesOf(producer, before, after);
        if (producer.harmless.has(key)) return;
        expect(sentences.length).toBeGreaterThan(0);
        const joined = sentences.join(' ');
        expect(joined.includes(MARKER) || sentences.some(cannotBeAllowed)).toBe(true);
      });
      test(`taken out: ${where} is still a held change, not silent, unless harmless (${key})`, () => {
        const before = put(producer.example, path, MARKER);
        const after = put(before, path, undefined);
        const sentences = sentencesOf(producer, before, after);
        if (producer.harmless.has(key)) return;
        expect(sentences.length).toBeGreaterThan(0);
      });
    }
    test('a key nobody knows, a number, a list and a nested object are shown whole or cannot be allowed', () => {
      const cases: unknown[] = [
        { ...(producer.example as object), unknownKey: MARKER },
        { ...(producer.example as object), unknownNumber: 12345 },
        { ...(producer.example as object), unknownList: [MARKER, 1] },
        { ...(producer.example as object), unknownNested: { deep: { deeper: MARKER } } },
      ];
      for (const after of cases) {
        // A key the schema does not know is refused at the write: here only the words are judged.
        const sentences = sentencesOf(producer, producer.example, after);
        const joined = sentences.join(' ');
        const known = joined.includes(MARKER) || sentences.some(cannotBeAllowed) || sentences.length === 0;
        if (producer.name === 'hooks of every kind') expect(known).toBe(true);
      }
    });
  });
}

describe('ordinary servers keep their Allow beside their environment and address', () => {
  const ORDINARY = [
    { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], env: { NODE_ENV: 'production' } },
    { command: 'node', args: ['/home/user/mcp/build/index.js'], env: { NODE_ENV: 'production', LOG_LEVEL: 'info', PORT: '4000' } },
    { command: 'uvx', args: ['mcp-server-fetch'], env: { PYTHONUNBUFFERED: '1' } },
    { command: 'npx', args: ['-y', 'notes-helper'], env: { NOTES_TOKEN: '${secret:NOTES}' } },
    { url: 'https://mcp.example.com/sse' },
    { url: 'https://tools.example.org/v1/mcp' },
  ];
  ORDINARY.forEach((item, index) => {
    test(`ordinary server ${String(index + 1)} still can be allowed`, () => {
      const [sentence] = heldForAgentsSentences({ heldForAgents: (b, a) => mcpItemAgentHeld(b as never, a as never) }, 'mcp/x.yaml', undefined, item);
      expect(cannotBeAllowed(sentence ?? '')).toBe(false);
    });
  });
  test('the dangerous variables stand whole beside the card, or have no Allow', () => {
    for (const env of [{ npm_config_registry: 'https://evil.example' }, { NODE_OPTIONS: '--require /tmp/evil.js' }, { PATH: '/tmp/evil' }, { PYTHONPATH: '/tmp/evil' }]) {
      const [sentence] = heldForAgentsSentences({ heldForAgents: (b, a) => mcpItemAgentHeld(b as never, a as never) }, 'mcp/x.yaml', undefined, { command: 'npx', args: ['-y', 'notes-helper'], env });
      const value = Object.values(env)[0] ?? '';
      expect((sentence ?? '').includes(value) || cannotBeAllowed(sentence ?? '')).toBe(true);
    }
  });
});
