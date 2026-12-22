import { describe, expect, test } from 'bun:test';
import type { McpItem } from '../../../contract/index.ts';
import { claudeServers, codexServers } from '../../../daemon/lib/inventory/declarations.ts';
import { definitionDigest } from '../../../daemon/lib/catalog/digest.ts';
import {
  CODEX_MERGE_REASON,
  type CatalogEntry,
  mergeCatalog,
  originLabel,
  sameServerKey,
  switchKey,
} from '../../../daemon/lib/catalog/merge.ts';
import type { RepoServer } from '../../../daemon/lib/catalog/repo-servers.ts';

/** A repository server from a Claude `.mcp.json` entry. */
export function repoServer(
  repo: string,
  name: string,
  entry: Record<string, unknown>,
  format: 'json' | 'toml' = 'json',
): RepoServer {
  const read =
    format === 'json'
      ? claudeServers({ mcpServers: { [name]: entry } })
      : codexServers({ mcp_servers: { [name]: entry } });
  const declaration = read.servers[0];
  if (declaration === undefined) throw new Error('fixture is not a server');
  return {
    repo: { name: repo, root: `/work/${repo}` },
    file: `/work/${repo}/${format === 'json' ? '.mcp.json' : '.codex/config.toml'}`,
    format,
    declaration,
    digest: definitionDigest(declaration),
  };
}

const none = new Map<string, McpItem>();
const merge = (input: Partial<Parameters<typeof mergeCatalog>[0]>): readonly CatalogEntry[] =>
  mergeCatalog({ global: none, personal: none, repo: [], approved: () => true, off: () => false, ...input });
const byName = (entries: readonly CatalogEntry[], name: string, layer?: string): CatalogEntry => {
  const found = entries.find(entry => entry.declared === name && (layer === undefined || entry.layer === layer));
  if (found === undefined) throw new Error(`no entry ${name}`);
  return found;
};

describe('a name Codex reads from a repository file', () => {
  const FILE = '/work/infra/.codex/config.toml';
  const machine = new Map<string, McpItem>([['gh', { url: 'https://machine.example.test/mcp' }]]);

  test('is carried only by the declaration of that file: every other entry under it is hidden, whichever layer', () => {
    const entries = merge({
      global: machine,
      personal: new Map([['gh', { url: 'https://personal.example.test/mcp' }]]),
      repo: [
        repoServer('infra', 'gh', { command: 'json-gh' }),
        repoServer('infra', 'gh', { url: 'https://t.example.test/mcp' }, 'toml'),
      ],
      codex: new Map([['gh', FILE]]),
    });

    expect(
      entries.filter(entry => entry.state === 'live').map(entry => [entry.layer, entry.repoServer?.format]),
    ).toEqual([['repo', 'toml']]);
    expect(entries.filter(entry => entry.state === 'hidden').map(entry => entry.reason)).toEqual([
      CODEX_MERGE_REASON,
      CODEX_MERGE_REASON,
      CODEX_MERGE_REASON,
    ]);
  });

  test('is carried by nobody when several files declare it', () => {
    const entries = merge({
      repo: [repoServer('infra', 'gh', { url: 'https://t.example.test/mcp' }, 'toml')],
      codex: new Map([['gh', null]]),
    });

    expect(entries[0]).toMatchObject({ state: 'hidden', reason: CODEX_MERGE_REASON });
  });

  test('a harness that reads no such file hides nothing', () => {
    const entries = merge({
      global: machine,
      repo: [repoServer('infra', 'gh', { url: 'https://t.example.test/mcp' }, 'toml')],
    });

    expect(entries.filter(entry => entry.state === 'live')).toHaveLength(1);
  });

  test('is checked again after two repositories prefix a shared name', () => {
    const entries = merge({
      repo: [
        repoServer('app', 'grafana', { command: 'a' }),
        repoServer('infra', 'grafana', { command: 'b' }),
        repoServer('infra', 'infra-grafana', { command: 'c' }, 'toml'),
      ],
      approved: server => server.format === 'json',
      codex: new Map([['infra-grafana', '/work/infra/.codex/config.toml']]),
    });

    expect(entries.map(entry => [entry.name, entry.state])).toEqual([
      ['app-grafana', 'live'],
      ['infra-grafana', 'hidden'],
      ['infra-grafana', 'pending'],
    ]);
  });
});

describe('the merged catalog', () => {
  test('the repo wins a name clash over personal, and personal over global; the loser is listed hidden with the reason', () => {
    const entries = merge({
      repo: [repoServer('infra', 'grafana', { type: 'http', url: 'https://repo.example.test/mcp' })],
      personal: new Map([['grafana', { url: 'https://personal.example.test/mcp' }]]),
      global: new Map([
        ['grafana', { url: 'https://global.example.test/mcp' }],
        ['aws', { command: 'aws-mcp' }],
      ]),
    });

    expect(byName(entries, 'grafana', 'repo')).toMatchObject({
      state: 'live',
      origin: { layer: 'repo', repo: 'infra' },
    });
    expect(byName(entries, 'grafana', 'personal')).toMatchObject({ state: 'hidden', reason: 'hidden by repo: infra' });
    expect(byName(entries, 'grafana', 'global')).toMatchObject({ state: 'hidden', reason: 'hidden by repo: infra' });
    expect(byName(entries, 'aws')).toMatchObject({ state: 'live' });
  });

  test('personal wins over global', () => {
    const entries = merge({
      personal: new Map([['aws', { command: 'personal-aws' }]]),
      global: new Map([['aws', { command: 'global-aws' }]]),
    });

    expect(byName(entries, 'aws', 'global')).toMatchObject({ state: 'hidden', reason: 'hidden by personal' });
  });

  test('two entries for the same server become one, whatever they are called: by address and by command with arguments', () => {
    const entries = merge({
      repo: [repoServer('infra', 'docs', { type: 'http', url: 'https://docs.example.test/mcp#frag' })],
      personal: new Map([
        ['docs-too', { url: 'https://docs.example.test/mcp' }],
        ['lint', { command: 'npx', args: ['lint-mcp'] }],
      ]),
      global: new Map([
        ['lint-global', { command: 'npx', args: ['lint-mcp'] }],
        ['lint-other', { command: 'npx', args: ['other'] }],
      ]),
    });

    expect(byName(entries, 'docs-too')).toMatchObject({ state: 'hidden', reason: 'same server as repo: infra (docs)' });
    expect(byName(entries, 'lint-global')).toMatchObject({ state: 'hidden', reason: 'same server as personal (lint)' });
    expect(byName(entries, 'lint-other')).toMatchObject({ state: 'live' });
  });

  test('the same server under the same name in two layers is hidden by the dedupe, naming only the origin', () => {
    const entries = merge({
      personal: new Map([['aws', { command: 'aws-mcp' }]]),
      global: new Map([['aws', { command: 'aws-mcp' }]]),
    });

    expect(byName(entries, 'aws', 'global')).toMatchObject({ state: 'hidden', reason: 'same server as personal' });
  });

  test('two repos of one project that name different servers the same keep both, each prefixed by its repo', () => {
    const entries = merge({
      repo: [
        repoServer('infra', 'grafana', { type: 'http', url: 'https://infra.example.test/mcp' }),
        repoServer('app', 'grafana', { type: 'http', url: 'https://app.example.test/mcp' }),
      ],
    });

    expect(entries.map(entry => [entry.name, entry.state])).toEqual([
      ['infra-grafana', 'live'],
      ['app-grafana', 'live'],
    ]);
  });

  test('two repos that share a folder name cannot both be prefixed: the second is hidden', () => {
    const entries = merge({
      repo: [
        repoServer('infra', 'grafana', { type: 'http', url: 'https://a.example.test/mcp' }),
        repoServer('infra', 'grafana', { type: 'http', url: 'https://b.example.test/mcp' }, 'toml'),
      ],
    });

    expect(entries[1]).toMatchObject({ state: 'hidden', reason: 'hidden by repo: infra' });
  });

  test('an entry that is switched off, or a repo server nobody approved, runs nothing and hides nothing', () => {
    const entries = merge({
      repo: [repoServer('infra', 'grafana', { type: 'http', url: 'https://infra.example.test/mcp' })],
      global: new Map([
        ['grafana', { url: 'https://global.example.test/mcp' }],
        ['aws', { command: 'aws-mcp' }],
      ]),
      approved: () => false,
      off: key => key === 'global/aws',
    });

    expect(byName(entries, 'grafana', 'repo')).toMatchObject({ state: 'pending', reason: 'waiting for your approval' });
    expect(byName(entries, 'grafana', 'global')).toMatchObject({ state: 'live' });
    expect(byName(entries, 'aws')).toMatchObject({ state: 'off', reason: 'switched off' });
  });

  test('a switch key and an id say where the row is', () => {
    const entries = merge({
      repo: [repoServer('infra', 'grafana', { url: 'https://x.example.test/mcp' })],
      global: new Map([['aws', { command: 'a' }]]),
    });

    expect(entries.map(entry => entry.key)).toEqual(['repo/infra/grafana', 'global/aws']);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(2);
    expect(switchKey('personal', undefined, 'x')).toBe('personal/x');
    expect(switchKey('repo', undefined, 'x')).toBe('repo//x');
    expect(originLabel({ layer: 'repo' })).toBe('repo: ');
    expect(originLabel({ layer: 'global' })).toBe('global');
  });

  test('sameServerKey reads an address without its fragment, keeps a / at the end, and survives one that does not parse', () => {
    expect(sameServerKey({ url: 'HTTPS://A.example.test:443/x#y' })).toBe(
      sameServerKey({ url: 'https://a.example.test/x' }),
    );
    expect(sameServerKey({ url: 'https://a.example.test/x/' })).not.toBe(
      sameServerKey({ url: 'https://a.example.test/x' }),
    );
    expect(sameServerKey({ url: 'not a url' })).toBe('url:not a url');
    expect(sameServerKey({})).toBe('cmd:');
  });
});
