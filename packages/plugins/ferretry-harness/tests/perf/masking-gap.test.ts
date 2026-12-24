/**
 * CORE-4c-3 (perf tier): the Ferretry harness's two masking calls never hold the main thread over 60 ms. The stand-in scope
 * holds the thread as the Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 * - the transcript entries: a window of records, each output up to 256 KiB (harness.ts WINDOW 5000; acp transcript). Worst case
 *   here: 8 records of 256 KiB.
 * - an app's call result: up to MAX_APP_CALL_BYTES, 4 MiB (contract/ids.ts). Worst case here: 3 MiB of text.
 * (The agent-process masker of `agent/mcp/lib/app-call.ts` masks inside the agent, not the daemon's thread, and is out of scope.)
 */
import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import type { CallContext, KernelPorts } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { ferretryHarness } from '../../daemon/harness.ts';
import { appRoutes } from '../../daemon/routes.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { SECRET, standIn } from '../support/masking-stand-in.ts';

test('transcript: 8 tool outputs of 256 KiB, p90 gap under 60 ms, and the sync text is never asked for them', async () => {
  const gauge = { big: 0, sliced: 0 };
  const records = Array.from({ length: 8 }, (_, index) => ({
    v: 1,
    at: `2026-12-02T09:00:${String(index).padStart(2, '0')}.000Z`,
    kind: 'tool-update',
    id: `t${String(index)}`,
    status: 'completed',
    output: `${SECRET} ${'y'.repeat(256 * 1024)}`,
    seq: index + 1,
  })) as unknown as AcpRecord[];
  const acp = { records: async (_ferret: string, limit: number) => records.slice(-limit) } as unknown as AcpApi;
  const harness = ferretryHarness({
    kernel: {
      redaction: standIn(gauge, true),
      identity: { binaries: { client: '/fake/fy' } },
    } as unknown as KernelPorts,
    mode: 'free',
    acp: () => acp,
  } as never);
  await harness.transcript.read('f1' as never); // warm

  const { gaps } = await gapsOfRepeated(async () => await harness.transcript.read('f1' as never));

  console.log(`ferretry-harness transcript 8 x 256 KiB outputs: ${describeGaps(gaps, 60)}`);
  expect(gauge.sliced).toBeGreaterThan(0);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
}, 60_000);

test('app call: a 3 MiB result, p90 gap under 60 ms, and the sync text is never asked for it', async () => {
  const gauge = { big: 0, sliced: 0 };
  const html = '<!doctype html><title>chart</title>';
  const sha256 = createHash('sha256').update(html).digest('hex');
  const record = {
    v: 1,
    at: '2026-12-02T09:00:01.000Z',
    kind: 'app',
    id: 't1',
    seq: 1,
    app: { server: 'charts', tool: 'plot', resourceUri: 'ui://charts/plot', sha256, bytes: html.length },
  } as unknown as AcpRecord;
  const acp = {
    records: async () => [record],
    request: async () => ok({ content: [{ type: 'text', text: `${SECRET} ${'y'.repeat(3 * 1024 * 1024)}` }] }),
  } as unknown as AcpApi;
  // The ferret's home, holding the one stored app: the route reads it again and asks for its approval before it calls the agent.
  const stored = new TextEncoder().encode(html);
  const home = {
    resolve: (path: string) => ok(path),
    lstat: async () => ({ kind: 'file', size: stored.byteLength }),
    readBytes: async () => stored,
  };
  const routes = appRoutes({
    kernel: { redaction: standIn(gauge, true), roots: { root: () => home } } as unknown as Pick<
      KernelPorts,
      'roots' | 'redaction'
    >,
    mcp: () => ({ allowScreen: async () => ({ allowed: true as const }) }),
    ferrets: () => ({ get: async (id: string) => ({ id, harness: 'ferretry-free' }) }) as never,
    acp: () => acp,
  });
  const call = {
    params: new Map([
      ['ferretId', 'f1'],
      ['sha256', sha256],
    ]),
    request: { text: async () => JSON.stringify({ method: 'tools/call', params: { name: 'plot', arguments: {} } }) },
  } as unknown as CallContext;
  const post = routes['POST /v1/ferrets/:ferretId/apps/:sha256/call'];
  await post(call); // warm

  const { gaps } = await gapsOfRepeated(async () => {
    expect((await post(call)).status).toBe(200);
  });

  console.log(`ferretry-harness app-call 3 MiB result: ${describeGaps(gaps, 60)}`);
  expect(gauge.sliced).toBeGreaterThan(0);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
}, 60_000);
