import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { AcpRecord } from '@ferretry/plugin-acp/contract';
import { ok } from '@ferretry/std';
import { readStoredApp } from '../../daemon/lib/apps.ts';
import { agentCommand } from '../../daemon/lib/environment.ts';
import { mcpServers } from '../../daemon/lib/mcp.ts';
import { transcriptEntries, transcriptTail } from '../../daemon/lib/transcript.ts';

const mcp = (name: string, config: unknown): LaunchPart => ({ kind: 'mcp', name, config }) as unknown as LaunchPart;
const refused = (config: unknown, sentence: string) => expect(() => mcpServers([mcp('s', config)])).toThrow(sentence);

describe('mcpServers refuses what it cannot hand an agent, in one sentence each', () => {
  test('names and values that are not a list of text', () => {
    refused({ command: 'x', env: 'FOO=bar' }, 'env is not a list of names and values');
    refused({ command: 'x', env: { FOO: 1 } }, 'env has a value that is not text');
    refused({ url: 'https://a.example', headers: ['x'] }, 'headers is not a list of names and values');
  });

  test('SSE, a stored secret in headers, and arguments that are not text', () => {
    refused({ url: 'https://a.example', type: 'sse' }, 'not SSE');
    refused({ url: 'https://a.example', headers: { Authorization: '${secret:TOKEN}' } }, 'needs a stored secret');
    refused({ command: 'x', args: 'not-a-list' }, 'unsupported MCP command');
    refused({ command: 'x', args: [1] }, 'unsupported MCP command');
  });
});

describe('agentCommand takes only canonical absolute words', () => {
  test('a relative or dotted path is refused, a canonical one is the closed command', () => {
    expect(() => agentCommand('free', 'relative/home', '/opt/fy')).toThrow('canonical absolute private home');
    expect(() => agentCommand('free', '/home/x', '/opt/../fy')).toThrow('canonical absolute fy program path');
    expect(agentCommand('strict', '/home/x', '/opt/fy').slice(-4)).toEqual([
      'FY_AGENT_MODE=strict',
      'FY_AGENT_HOME=/home/x',
      '/opt/fy',
      'acp',
    ]);
  });
});

describe('readStoredApp refuses bytes that are not text', () => {
  test('a stored file whose hash matches but is not UTF-8 is not-text', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0xfd]);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const home = {
      resolve: (path: string) => ok(path),
      lstat: async () => ({ kind: 'file', size: bytes.byteLength }),
      readBytes: async () => bytes,
    } as unknown as RootHandle;
    expect(await readStoredApp(home, sha)).toEqual({ ok: false, refusal: 'not-text' });
  });
});

const at = '2026-12-02T09:00:01.000Z';

describe('the transcript shows an app’s sandbox rules and an error as the records say', () => {
  test('an app record carries its csp domains and border preference through', () => {
    const records: readonly AcpRecord[] = [
      {
        v: 1,
        at,
        kind: 'app',
        id: 't1',
        seq: 1,
        app: {
          server: 'charts',
          tool: 'plot',
          resourceUri: 'ui://charts/plot',
          sha256: 'a'.repeat(64),
          bytes: 10,
          csp: { connectDomains: ['https://api.example'], resourceDomains: ['https://cdn.example'] },
          prefersBorder: true,
          serverDigest: 'abcdef0123456789',
        },
      },
    ];
    const text = JSON.stringify(transcriptEntries(records));
    expect(text).toContain('abcdef0123456789');
    expect(text).toContain('https://api.example');
    expect(text).toContain('https://cdn.example');
    expect(text).toContain('prefersBorder');
  });

  test('an error record is an error in the tail', () => {
    const records: readonly AcpRecord[] = [{ v: 1, at, kind: 'error', message: 'the agent reported an error', seq: 1 }];
    expect(transcriptTail(records).map(entry => entry.kind)).toEqual(['error']);
  });

  test('a record kind a newer agent writes is left out of the tail, not guessed at', () => {
    const records = [{ v: 1, at, kind: 'from-the-future', seq: 1 }] as unknown as readonly AcpRecord[];
    expect(transcriptTail(records)).toEqual([]);
  });
});
