import { expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { mcpOAuthSecretNames, type McpTokenBindingsFile } from '../../contract/index.ts';
import { tokenBindingsFeature } from '../../daemon/features/token/launch.ts';
import type { McpLaunchSubject } from '../../daemon/lib/launch-parts.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

const subject = { ferret: 'f1', harness: 'claude-code', folder: '/work', runtime: 'work' } as McpLaunchSubject;
const names = mcpOAuthSecretNames('linear', 'https://linear.example.test/mcp');

test('completed preparation writes once, never blocks launch on save failure, and helper reads are read-only', async () => {
  let file: McpTokenBindingsFile | undefined;
  let at = 10;
  let launchedAt = 9;
  let running = true;
  let readable = true;
  let writable = true;
  let writes = 0;
  const warnings: string[] = [];
  const state = {
    read: async () => ({ ok: readable, value: file }),
    write: async (_definition: unknown, value: McpTokenBindingsFile) => {
      if (!writable) throw new Error('disk');
      writes++;
      file = structuredClone(value);
    },
  } as unknown as StatePort;
  const ferrets = {
    list: async () =>
      running
        ? [{ id: 'f1', harness: subject.harness, runtime: subject.runtime, folder: subject.folder, state: 'working' }]
        : [],
    handle: async () => String(launchedAt),
    launchRecord: async () => ({ at: new Date(launchedAt).toISOString() }),
  } as unknown as FerretsApi;
  const boot = () => tokenBindingsFeature(state, ferrets, { warn: line => warnings.push(line) }, { nowMs: () => at });
  const feature = boot();
  await (await feature.preparing(subject))(new Map([[names.variable, names.access]]));
  expect(writes).toBe(1);
  expect([...(await feature.committed(subject))]).toEqual([]);
  launchedAt = 11;
  expect([...(await boot().committed(subject))]).toEqual([[names.variable, names.access]]);
  expect(writes).toBe(1);
  at = 12;
  writable = false;
  const launch = new McpLaunchParts({
    tokenBindings: feature,
    client: 'fy',
    items: () => new Map([['linear', { auth: 'oauth', url: 'https://linear.example.test/mcp' }]]),
    held: async () => new Set([names.access]),
    renewal: { refreshForLaunch: async () => undefined },
    layered: async () => new Set(['linear']),
    mcpFormat: () => 'json',
  });
  expect((await launch.parts(subject as never)).some(part => part.kind === 'mcp')).toBe(true);
  launchedAt = 13;
  expect([...(await feature.committed(subject))]).toEqual([]);
  expect(warnings).toHaveLength(1);
  running = false;
  expect([...(await feature.committed(subject))]).toEqual([]);
  writable = true;
  at = 14;
  await (await feature.preparing(subject))(new Map([[names.variable, names.access]]), 'without-wrapper');
  expect(file?.evidence).toHaveLength(1);
  readable = false;
  running = true;
  await expect(feature.committed(subject)).rejects.toThrow('unreadable');
});
