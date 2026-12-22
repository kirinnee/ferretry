/**
 * The Time route over the REAL Conversation reader and the real Usage half: a Claude transcript and a Codex rollout, each a file
 * of invented records shaped like the harness's own. What is asked is that the timeline says what the records say (a command left
 * running, a poll that ended it, a ferret's message ending a gap), that its cost is the very figure Context shows, that no text
 * leaves, and who may read whose.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { peerEnvelopePreamble } from '@ferretry/core-mailbox/contract';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { device, fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { type ContextAnalysis, type TimeAnalysis, TimeAnalysisSchema, TimeCallsSchema } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

const stamp = (n: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9) + n * 1_000);

const CLAUDE_USAGE = (write: number, read: number) => ({
  input_tokens: 10,
  output_tokens: 20,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 },
});
const claude = (n: number, type: string, message: object, extra: object = {}) => ({
  type,
  uuid: `${type}-${String(n)}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message,
  ...extra,
});
const assistant = (n: number, id: string, content: object[], write = 0, read = 4_000) =>
  claude(n, 'assistant', {
    id,
    model: 'claude-sonnet-5-5',
    role: 'assistant',
    type: 'message',
    content,
    usage: CLAUDE_USAGE(write, read),
  });
const user = (n: number, content: string | object[], extra: object = {}) =>
  claude(n, 'user', { role: 'user', content }, extra);
const BANNER = peerEnvelopePreamble({
  name: 'brent',
  sessionId: 'invented-session',
  kind: 'message',
  clientName: 'fy',
});

const CLAUDE = [
  user(0, 'Invented private brief.'),
  assistant(
    2,
    'req-1',
    [
      {
        type: 'tool_use',
        id: 'bg',
        name: 'Bash',
        input: { command: 'cd /w && nice bun run build', run_in_background: true },
      },
    ],
    4_000,
    0,
  ),
  user(4, [
    {
      type: 'tool_result',
      tool_use_id: 'bg',
      content: 'Command running in background with ID: bx1abc. Output: /tmp/o',
    },
  ]),
  assistant(6, 'req-2', [{ type: 'text', text: 'Invented reply.' }]),
  user(
    90,
    '<task-notification>\n<task-id>bx1abc</task-id>\n<status>completed</status>\n<summary>Background command done (exit code 0)</summary>\n</task-notification>',
    { origin: { kind: 'task-notification' } },
  ),
  assistant(92, 'req-3', [{ type: 'text', text: 'Invented reply.' }]),
  user(200, `${BANNER}Invented note from another ferret.`),
  assistant(202, 'req-4', [{ type: 'text', text: 'Invented reply.' }], 4_000, 0),
];

const codex = (n: number, type: string, payload: object) => ({ timestamp: stamp(n), ordinal: n, type, payload });
const response = (n: number, payload: object) => codex(n, 'response_item', payload);
const tokens = (n: number, total: number) =>
  codex(n, 'event_msg', {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: total - 20, cached_input_tokens: 0, output_tokens: 20, total_tokens: total },
      last_token_usage: {
        input_tokens: 1_000,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 20,
        reasoning_output_tokens: 0,
        total_tokens: 1_020,
      },
      model_context_window: 200_000,
    },
    rate_limits: null,
  });
const CODEX = [
  codex(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
  codex(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
  codex(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
  response(2, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Invented private brief.' }] }),
  tokens(4, 1_020),
  response(5, {
    type: 'custom_tool_call',
    status: 'completed',
    call_id: 'c1',
    name: 'exec',
    input:
      'const r = await tools.exec_command({"cmd":"bun run build","workdir":"/w","yield_time_ms":10000});\ntext(r.output);\n',
  }),
  response(15, {
    type: 'custom_tool_call_output',
    call_id: 'c1',
    output: 'Script running with cell ID 7\nWall time 10.0 seconds\nOutput:\n',
  }),
  response(16, {
    type: 'function_call',
    call_id: 'c2',
    name: 'wait',
    arguments: '{"cell_id":"7","yield_time_ms":1000}',
  }),
  response(56, {
    type: 'function_call_output',
    call_id: 'c2',
    output: 'Script completed\nWall time 40.0 seconds\nOutput:\n',
  }),
  tokens(58, 2_040),
  codex(59, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
];

const CATALOGS: readonly ModelPriceCatalog[] = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: 'claude-sonnet-5-5',
          price: {
            provider: 'anthropic',
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
  {
    id: 'openai',
    codex: {
      models: [
        {
          id: 'gpt-6.2-sol',
          price: {
            provider: 'openai',
            input: 1,
            output: 8,
            cacheRead: 0.1,
            reasoning: 8,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];

async function boot() {
  const fake = new FakeFerrets();
  const files = new Map<FerretId, { format: string; bytes: Uint8Array }>();
  const put = (
    name: string,
    format: 'claude' | 'codex',
    records: readonly object[],
    parent?: string,
    state: 'working' | 'stopped' = 'stopped',
  ) => {
    const id = ferretId(name);
    files.set(id, { format, bytes: new TextEncoder().encode(`${records.map(r => JSON.stringify(r)).join('\n')}\n`) });
    fake.add({
      id,
      harness: format === 'codex' ? 'codex' : 'claude-code',
      state,
      login: 'work',
      createdAt: stamp(0),
      ...(parent === undefined ? {} : { parent: ferretId(parent) }),
    });
  };
  put('lead', 'claude', CLAUDE);
  put('helper', 'codex', CODEX, 'lead');
  put('sibling', 'claude', CLAUDE);
  const ferrets = Object.assign(fake, {
    harness: async (id: FerretId) =>
      ({
        transcriptBytes: async (): Promise<HarnessTranscriptBytes | undefined> => {
          const file = files.get(id);
          if (file === undefined) return undefined;
          return {
            format: file.format,
            file: `invented-file-${id}`,
            size: file.bytes.length,
            mtimeMs: 1,
            ownerCreatedAt: stamp(0),
            spendFromOffset: 0,
            read: async (offset: number, length: number) => file.bytes.slice(offset, offset + length),
            stat: async () => ({ size: file.bytes.length, mtimeMs: 1 }),
            close: async () => undefined,
          };
        },
      }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  return await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(stamp(1_000)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
}

const timeOf = async (h: Awaited<ReturnType<typeof boot>>, id: string, query: Record<string, string> = {}) =>
  await h.request('GET', `/v1/ferrets/${id}/time`, { query });
const shape = (answer: TimeAnalysis): string[] =>
  answer.main.map(
    span => `${span.kind}${span.waiting ? '*' : ''} ${String(span.from / 1_000)}-${String(span.to / 1_000)}`,
  );

describe('GET /v1/ferrets/:ferretId/time over the real reader', () => {
  test('Claude: a build left running, its end report and another ferret’s message', async () => {
    const h = await boot();
    const response = await timeOf(h, 'lead');
    expect(response.status).toBe(200);
    const answer = TimeAnalysisSchema.parse(response.json());
    expect(answer).toMatchObject({ status: 'read', live: false, wallMs: 202_000 });
    expect(shape(answer)).toEqual([
      'model 0-2',
      'build 2-4',
      'model 4-6',
      'build* 6-90',
      'model 90-92',
      'ferret* 92-200',
      'model 200-202',
    ]);
    expect(answer.beside).toEqual([
      expect.objectContaining({ kind: 'build', endKnown: true, from: 2_000, to: 90_000, command: 'build' }),
    ]);
    expect(answer.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(answer.wallMs);
    // nothing of the transcript's text, command or handles leaves
    const raw = JSON.stringify(answer);
    for (const text of ['Invented', 'bx1abc', 'nice bun', '/w']) expect(raw).not.toContain(text);
    await h.stop();
  });

  test('Codex: a command kept running and polled is one row beside from its first call to the poll that ended it', async () => {
    const h = await boot();
    const answer = TimeAnalysisSchema.parse((await timeOf(h, 'helper')).json());
    // the command goes on beside as ONE row from its first call to the poll that ended it; the first stretch and each poll wait in
    // its kind, and the model's own time between them stays the model's
    expect(answer.beside).toEqual([
      expect.objectContaining({
        kind: 'build',
        command: 'build',
        endKnown: true,
        from: 5_000 - 1_000,
        to: 56_000 - 1_000,
      }),
    ]);
    const builds = answer.main.filter(span => span.kind === 'build');
    expect(builds.length).toBeGreaterThanOrEqual(2);
    expect(answer.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(answer.wallMs);
    await h.stop();
  });

  test('its cost is the very figure Context shows, to the micro, in four parts that add up', async () => {
    const h = await boot();
    for (const id of ['lead', 'helper']) {
      const answer = TimeAnalysisSchema.parse((await timeOf(h, id)).json());
      const context = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      expect(answer.cost.usdMicros).toBe(context.kpis.cost.usdMicros);
      expect(answer.cost.usdMicros).toBeGreaterThan(0);
      const { parts } = answer.cost;
      expect(parts.cached + parts.rebuilt + parts.fresh + parts.output).toBe(answer.cost.usdMicros);
    }
    await h.stop();
  });

  test('a limited phone and a person can read it, and an unusable window is refused', async () => {
    const h = await boot();
    const status = async (as?: ReturnType<typeof device>): Promise<number> =>
      (await h.request('GET', '/v1/ferrets/lead/time', as === undefined ? {} : { as })).status;
    expect(await status(device('phone', ['fleet.use']))).toBe(200);
    expect(await status()).toBe(200);
    expect((await timeOf(h, 'lead', { from: '5', to: '5' })).status).toBe(400);
    await h.stop();
  });

  test('Calls: a command left running is one run of its whole length, in Claude and in Codex, and no text leaves', async () => {
    const h = await boot();
    const callsOf = async (id: string) => await h.request('GET', `/v1/ferrets/${id}/time/calls`);
    const claudeCalls = TimeCallsSchema.parse((await callsOf('lead')).json());
    expect(claudeCalls.slowest.map(row => [row.tool, row.group, row.ms, row.waiting])).toEqual([
      ['Bash', 'build', 88_000, false],
    ]);
    const codexCalls = TimeCallsSchema.parse((await callsOf('helper')).json());
    expect(codexCalls.slowest.map(row => [row.group, row.ms])).toEqual([['build', 51_000]]);
    // this host runs no call meter: every reading is absent and it says so
    expect([claudeCalls.meter.state, claudeCalls.slowest[0]?.reading, claudeCalls.heaviest]).toEqual(['off', null, []]);
    for (const text of ['Invented', 'bx1abc', 'nice bun', '/w'])
      expect(JSON.stringify(claudeCalls)).not.toContain(text);
    // who may read whose: a ferret reads its own lineage only
    const as = { as: { ferret: 'helper' } } as never;
    expect((await h.request('GET', '/v1/ferrets/lead/time/calls', as)).status).toBe(403);
    await h.stop();
  });
});
