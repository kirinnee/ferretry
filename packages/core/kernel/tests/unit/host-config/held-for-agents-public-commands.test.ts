/**
 * The usual commands keep their Allow (lizzette): ordinary public MCP server and hook commands from the READMEs of well-known
 * tools, with the long words ordinary commands carry (commit shas, image digests, uuids, nix store paths, versions, urls with
 * an id). Made-up paths and ids; the point is the SHAPE. A command here that lost its Allow would make the one rule
 * "what hides a value has no Allow" cost more than a raw key's owner pays.
 */
import { describe, expect, test } from 'bun:test';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';
import { mcpItemAgentHeld } from '../../../../../plugins/mcp/contract/agent-hold.ts';
import type { McpItem } from '../../../../../plugins/mcp/contract/wire.ts';

const SHA40 = ['3f2a9c1d8e', '7b6a5f4e3d', '2c1b0a9f8e', '7d6c5b4a39'].join('');
const DIGEST = ['9a8b7c6d5e4f3a2b', '1c0d9e8f7a6b5c4d', '3e2f1a0b9c8d7e6f', '5a4b3c2d1e0f9a8b'].join('');
const UUID = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
const STORE = ['6w3m9l2n7s8d4f1h', '0q5r2v9x1b3c7k4j'].join('');

const USUAL: readonly string[] = [
  'npx -y @modelcontextprotocol/server-filesystem /Users/name/Desktop /Users/name/Downloads',
  'npx -y @modelcontextprotocol/server-memory',
  'npx -y @modelcontextprotocol/server-sequential-thinking',
  'npx -y @modelcontextprotocol/server-github',
  'npx -y @modelcontextprotocol/server-puppeteer',
  'npx -y @modelcontextprotocol/server-brave-search',
  'npx -y @modelcontextprotocol/server-everything',
  'npx -y @playwright/mcp@latest',
  'npx @playwright/mcp@0.0.34 --headless --browser chromium',
  'npx -y @upstash/context7-mcp@latest',
  'npx -y chrome-devtools-mcp@latest',
  'npx -y @notionhq/notion-mcp-server',
  'npx -y firecrawl-mcp',
  'npx -y mcp-remote https://mcp.example.com/sse',
  'npx -y supergateway --sse https://example.com/sse',
  'npx -y @modelcontextprotocol/server-postgres postgresql://localhost/mydb',
  'npx -y pkg@1.2.3',
  'bunx --bun @modelcontextprotocol/server-everything',
  'uvx mcp-server-git --repository /path/to/git/repo',
  'uvx mcp-server-fetch',
  'uvx mcp-server-time --local-timezone=America/Los_Angeles',
  'pipx run mcp-server-fetch',
  `uvx --from git+https://github.com/example/repo@${SHA40} mcp-server`,
  'uv run --with mcp[cli]==1.2.0 mcp run server.py',
  'python -m mcp_server_sqlite --db-path ~/test.db',
  'node /home/user/mcp/build/index.js',
  `/nix/store/${STORE}-nodejs-22.11.0/bin/node server.js`,
  'deno run --allow-net jsr:@scope/pkg',
  'cargo run --release -- --config /etc/mcp.toml',
  'docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server',
  `docker run -i --rm ghcr.io/github/github-mcp-server@sha256:${DIGEST}`,
  'docker run --rm -i mcp/postgres postgresql://host.docker.internal:5432/mydb',
  `docker pull alpine@sha256:${DIGEST}`,
  `git checkout ${SHA40}`,
  'git show a1b2c3d',
  `curl https://example.com/api/${UUID}/status`,
  'prettier --write "$CLAUDE_FILE_PATHS"',
  "jq -r '.tool_input.file_path' | xargs npx prettier --write",
  `echo "$(date) done" >> ~/.claude/log.txt`,
  'notify-send "Claude Code" "needs your attention"',
  'bash -c \'cd "$CLAUDE_PROJECT_DIR" && npm test\'',
  'afplay /System/Library/Sounds/Glass.aiff',
  '~/.claude/hooks/validate-bash.py',
  './scripts/lint.sh --fix',
  'GITHUB_PERSONAL_ACCESS_TOKEN=${secret:GITHUB} npx -y @modelcontextprotocol/server-github',
  'npx -y notes-helper --token ${secret:NOTES}',
  'tool --token-file /run/secrets/notes',
  'tool --token $NOTES_TOKEN',
];

/**
 * KNOWN LOST (counted, not hidden): a command that the shared masking rule (`credential-words`, std) reads as a key by its look
 * and not by a credential word. One of 47 public commands today: a 40-letter commit sha glued into a flake reference. The cure
 * is a look-of-a-key change in the shared rule, not in this one (lizzette: more than 2 would mean the rule costs too much).
 */
const KNOWN_LOST: readonly string[] = [`nix run github:NixOS/nixpkgs/${SHA40}#hello`];

const sentenceOf = (command: string): string => {
  const [sentence] = heldForAgentsSentences(
    {
      heldForAgents: () => [
        { words: `a new MCP server will start “${command}” in ferrets that use it`, plain: 'a new MCP server' },
      ],
    },
    'mcp/x.yaml',
    undefined,
    {},
  );
  return sentence ?? '';
};

describe('the usual public commands keep their Allow', () => {
  for (const command of USUAL) {
    test(`allowed and shown whole: ${command.slice(0, 80)}`, () => {
      const sentence = sentenceOf(command);
      expect(cannotBeAllowed(sentence)).toBe(false);
      expect(sentence).toContain(command);
    });
  }
  test('the count: only the known one lost its Allow, 1 of 47', () => {
    const lost = [...USUAL, ...KNOWN_LOST].filter(command => cannotBeAllowed(sentenceOf(command)));
    expect(lost).toEqual([...KNOWN_LOST]);
    expect(USUAL.length + KNOWN_LOST.length).toBeGreaterThanOrEqual(40);
  });
});

/**
 * The same, with the ENVIRONMENT and the ADDRESS a real server carries (yasmina): an ordinary server that sets `NODE_ENV=production`,
 * a region, a log level or a `${secret:NAME}` keeps its Allow, and an ordinary address (path, query, port) is shown whole with one.
 * Made-up hosts and ids. These go through the real MCP words, not a sentence written here.
 */
const ENV_SERVERS: readonly McpItem[] = [
  {
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${secret:GITHUB}' },
  },
  { command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: { NODE_ENV: 'production' } },
  {
    command: 'npx',
    args: ['-y', 'notes-helper'],
    env: { LOG_LEVEL: 'debug', NODE_ENV: 'production', TZ: 'America/Los_Angeles' },
  },
  { command: 'uvx', args: ['mcp-server-fetch'], env: { NOTES_REGION: 'eu-west-1' } },
  { command: 'uvx', args: ['--python', '3.12', 'mcp-server-git'], env: { PYTHONUNBUFFERED: '1' } },
  {
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    env: { BRAVE_API_KEY: '${secret:BRAVE}' },
  },
  { command: 'node', args: ['/Users/name/tools/server.js'], env: { HOME: '/Users/name', DEBUG: 'mcp:*' } },
  { command: 'npx', args: ['-y', 'notes-helper'], env: { npm_config_registry: 'https://registry.npmjs.org/' } },
  { command: 'docker', args: ['run', '-i', '--rm', `ghcr.io/example/mcp@sha256:${DIGEST}`], env: { TZ: 'UTC' } },
  { command: 'bun', args: ['x', 'notes-helper'], env: { PATH: '/usr/local/bin:/usr/bin:/bin' } },
];
const ADDRESSES: readonly string[] = [
  'https://mcp.example.com/sse',
  'https://api.example.com/v1/mcp',
  'http://localhost:3000/mcp',
  'https://example.com/mcp?tools=files,search',
  'https://mcp.example.com:8443/mcp',
];
/** KNOWN LOST (counted, not hidden): an address with a uuid in its path reads as a key by its look in the shared rule (the same point as the nix sha). */
const KNOWN_LOST_ADDRESSES: readonly string[] = [`https://mcp.example.com/v1/${UUID}/sse`];
const mcpWords = (item: McpItem): string => {
  const [sentence] = heldForAgentsSentences(
    { heldForAgents: () => mcpItemAgentHeld(undefined, item) },
    'mcp/x.yaml',
    undefined,
    {},
  );
  return sentence ?? '';
};

describe('ordinary servers keep their Allow with their environment and their address', () => {
  for (const server of ENV_SERVERS) {
    test(`allowed, environment shown whole: ${server.command} ${(server.args ?? []).join(' ').slice(0, 50)} ${Object.keys(server.env ?? {}).join(',')}`, () => {
      const sentence = mcpWords(server);
      expect(cannotBeAllowed(sentence)).toBe(false);
      for (const [name, value] of Object.entries(server.env ?? {})) expect(sentence).toContain(`${name}=${value}`);
    });
  }
  for (const url of ADDRESSES) {
    test(`allowed, address shown whole: ${url}`, () => {
      const sentence = mcpWords({ url });
      expect(cannotBeAllowed(sentence)).toBe(false);
      expect(sentence).toContain(url);
    });
  }
  test(`the count with environment and address: ${String(ENV_SERVERS.length)} servers and ${String(ADDRESSES.length + KNOWN_LOST_ADDRESSES.length)} addresses, only the known one lost`, () => {
    const lostServers = ENV_SERVERS.filter(server => cannotBeAllowed(mcpWords(server)));
    const lostAddresses = [...ADDRESSES, ...KNOWN_LOST_ADDRESSES].filter(url => cannotBeAllowed(mcpWords({ url })));
    expect(lostServers).toEqual([]);
    expect(lostAddresses).toEqual([...KNOWN_LOST_ADDRESSES]);
  });
});
