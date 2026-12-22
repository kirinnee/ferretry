import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpMcpServerSpec, McpHost } from '../../../ferretry-harness/contract/index.ts';
import { mcpServers } from '../../../ferretry-harness/daemon/lib/mcp.ts';
import { connectMcp } from '../../../ferretry-harness/agent/mcp/index.ts';
import { launchWrapped, type WrappedLaunch } from '../support/wrapped-upstream.ts';

/**
 * AN ACP HARNESS (Ferretry's own, `ferretry-harness`, whose agent is in this repository) USES A WRAPPED SERVER, and the token
 * expiring mid-session does not reach it. The real pieces end to end: the production `McpLaunchParts`, a real wrapper child
 * process, the harness's own conversion of the launch parts into the ACP `mcpServers` list (`daemon/lib/mcp.ts`) and its real
 * MCP host connecting and calling over streamable HTTP, against a fake server whose fake tokens live two seconds. No model
 * is involved: the host's `tools.call` is what a model's tool call becomes. Loopback only.
 */
const NEVER = new AbortController().signal;
let launched: WrappedLaunch;
let home: string;
let host: McpHost;
let spec: AcpMcpServerSpec;

beforeAll(async () => {
  launched = await launchWrapped({ harness: 'ferretry-harness', format: 'json', acp: true, lifeMs: 2_000 });
  home = await mkdtemp(join(tmpdir(), 'fy-acp-wrapper-'));
  const [served] = mcpServers(launched.parts);
  if (served === undefined || !('url' in served)) throw new Error('the launch did not give the ACP harness the server');
  // The ACP spelling of the same entry: headers as a {name, value} list.
  spec = {
    name: served.name,
    type: 'http',
    url: served.url,
    headers: Object.entries(served.headers).map(([name, value]) => ({ name, value })),
  };
  host = await connectMcp(spec === undefined ? [] : [spec], {
    home,
    signal: NEVER,
    mask: text => text,
    note: () => undefined,
    client: { name: 'ferretry-harness', version: '5.0.0' },
  });
}, 60_000);

afterAll(async () => {
  await host?.close();
  launched?.dispose();
  if (home !== undefined) await rm(home, { recursive: true, force: true });
});

test('the ACP harness is handed the wrapper’s plain address: no header, and no token anywhere it can read', () => {
  expect(spec).toMatchObject({ type: 'http', headers: [] });
  const written = JSON.stringify([launched.parts, spec]);
  expect(written).toContain('/w/');
  expect(written).not.toContain(launched.upstream.url);
  expect(written).not.toContain('Authorization');
  expect(written).not.toContain('fake-access-');
});

test('a call works, the token expires mid-session, and the next call still works on a renewed token', async () => {
  const first = await host.tools.call('linear__echo', {}, NEVER);
  expect(first.ok).toBe(true);
  const firstToken = launched.upstream.calls.find(call => call.tool === 'echo')?.bearer;
  expect(firstToken).toContain('fake-access-1-');

  // Two seconds is the life of every fake token: this one is dead by the next call.
  await Bun.sleep(2_500);
  const second = await host.tools.call('linear__echo', {}, NEVER);
  expect(second.ok).toBe(true);

  const echoes = launched.upstream.calls.filter(call => call.tool === 'echo');
  const answered = echoes.filter(call => call.status === 200);
  expect(answered).toHaveLength(2);
  // The second answer carried a token the sign-in issued AFTER the first one, and the wrapper renewed exactly because the first died.
  expect(answered[1]?.bearer).not.toBe(answered[0]?.bearer);
  expect(launched.signIn.renewed.length).toBeGreaterThanOrEqual(1);
  // The one refusal the server gave is the dead token the wrapper met; the wrapper renewed and retried, so the harness never saw it.
  expect(echoes.filter(call => call.status === 401)).toHaveLength(1);
  // Every token the server saw is one the fake sign-in issued, and none of them is anywhere in what the harness holds.
  for (const call of launched.upstream.calls)
    expect(launched.signIn.issued.some(token => call.bearer === `Bearer ${token}`)).toBe(true);
  for (const token of launched.signIn.issued) expect(JSON.stringify([launched.parts, spec])).not.toContain(token);
}, 60_000);
