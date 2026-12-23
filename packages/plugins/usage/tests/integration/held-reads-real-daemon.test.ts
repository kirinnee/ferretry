/**
 * THE HELD READS OF CONTEXT AND PACK against the REAL daemon half: the real routes (`GET /v1/ferrets/:ferretId/context` and
 * `.../time/pack`), the real Conversation reader over a transcript file, and the app's own reads (`fetchContext`, `fetchPack`,
 * the real `heldRead` of the kernel manifest). Only the carrier between them is a few lines: a `conditional` that sends the tag as
 * `If-None-Match` and answers what the route answers (200 with its `ETag`, or 304).
 *
 * What is asked: the first read is whole and carries a tag; the second sends that tag and is told 304, and the page keeps THE SAME
 * parsed object; one more line in the transcript is a new whole answer with the new numbers, under a new tag; a person's press
 * (Recompute, Try again) is whole and sends no tag; the breakdown is its own held read.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { PluginConditionalAnswer, PluginConditionalInit } from '@ferretry/kernel/manifest';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs } from '@ferretry/std';
import usage from '../../daemon/index.ts';
import { fetchContext } from '../../app/features/context/context-api.ts';
import { fetchPack } from '../../app/features/time/time-api.ts';
import { DaemonCallError, type UsageClient } from '../../app/shell.ts';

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

const RECORDS = [
  user(0, 'Invented private brief.'),
  assistant(2, 'req-1', [{ type: 'text', text: 'Invented reply.' }], 4_000, 0),
  user(10, 'Invented follow-up.'),
  assistant(12, 'req-2', [{ type: 'text', text: 'Invented reply.' }], 0, 4_000),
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
  const id = ferretId('lead');
  const lines: object[] = [...RECORDS];
  const encode = () => new TextEncoder().encode(`${lines.map(r => JSON.stringify(r)).join('\n')}\n`);
  fake.add({ id, harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  const ferrets = Object.assign(fake, {
    harness: async (_id: FerretId) =>
      ({
        transcriptBytes: async (): Promise<HarnessTranscriptBytes | undefined> => {
          const bytes = encode();
          return {
            format: 'claude',
            file: 'invented-file-lead',
            size: bytes.length,
            mtimeMs: bytes.length,
            ownerCreatedAt: stamp(0),
            spendFromOffset: 0,
            read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
            stat: async () => ({ size: bytes.length, mtimeMs: bytes.length }),
            close: async () => undefined,
          };
        },
      }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(stamp(1_000)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  return { h, append: (...more: object[]) => void lines.push(...more) };
}

/** What the page's client does against this daemon: the route's own answer, and every read as it was sent. */
function carrier(h: Awaited<ReturnType<typeof boot>>['h']) {
  const sent: {
    readonly route: string;
    readonly kind: 'conditional' | 'call';
    readonly tag: string | undefined;
    readonly status: number;
  }[] = [];
  const pathOf = (route: string, params: Readonly<Record<string, string>>): string =>
    route.slice(route.indexOf(' ') + 1).replace(/:(\w+)/gu, (_, name: string) => params[name] ?? '');
  const client = {
    call: (async (route: string, init: { params?: Record<string, string>; query?: Record<string, string> } = {}) => {
      const answer = await h.request('GET', pathOf(route, init.params ?? {}), { query: init.query ?? {} });
      sent.push({ route, kind: 'call', tag: undefined, status: answer.status });
      if (answer.status !== 200) throw new DaemonCallError(answer.status, 'refused', answer.body);
      return answer.json();
    }) as UsageClient['call'],
    conditional: async (
      route: string,
      params: Readonly<Record<string, string>>,
      init: PluginConditionalInit = {},
    ): Promise<PluginConditionalAnswer> => {
      const answer = await h.request('GET', pathOf(route, params), {
        query: init.query ?? {},
        ...(init.ifNoneMatch === undefined ? {} : { headers: { 'if-none-match': init.ifNoneMatch } }),
      });
      sent.push({ route, kind: 'conditional', tag: init.ifNoneMatch, status: answer.status });
      const etag = answer.headers.get('etag');
      if (answer.status === 304) return { status: 304, ...(etag === undefined ? {} : { etag }) };
      if (answer.status !== 200) throw new DaemonCallError(answer.status, 'refused', answer.body);
      return { status: 200, ...(etag === undefined ? {} : { etag }), body: answer.json() };
    },
  } as unknown as UsageClient;
  return { client, sent };
}

const POLL = { fresh: false, press: false } as const;
const MORE = [
  user(300, 'One more line.'),
  assistant(302, 'req-3', [{ type: 'text', text: 'One more reply.' }], 0, 8_000),
];

describe('Context held read over the real daemon half', () => {
  test('whole with its tag, then 304 and the SAME object, then one more line is a new whole answer; a press is whole', async () => {
    const { h, append } = await boot();
    const { client, sent } = carrier(h);
    const first = await fetchContext(client, 'lead', 'self', POLL);
    expect(first.unchanged).toBe(false);
    expect(sent[0]).toMatchObject({ kind: 'conditional', tag: undefined, status: 200 });
    const second = await fetchContext(client, 'lead', 'self', POLL);
    expect(sent[1]?.tag).toBeDefined();
    expect(sent[1]).toMatchObject({ status: 304 });
    expect(second.unchanged).toBe(true);
    expect(second.value).toBe(first.value);
    // One more line in the transcript: the held tag no longer names the answer, so the daemon answers whole, with new numbers.
    append(...MORE);
    const third = await fetchContext(client, 'lead', 'self', POLL);
    expect(sent[2]?.tag).toBe(sent[1]?.tag);
    expect(sent[2]).toMatchObject({ status: 200 });
    expect(third.unchanged).toBe(false);
    expect(third.value).not.toBe(first.value);
    expect(JSON.stringify(third.value.kpis)).not.toBe(JSON.stringify(first.value.kpis));
    // And the next ask is tagged with the NEW tag and unchanged again.
    const fourth = await fetchContext(client, 'lead', 'self', POLL);
    expect(sent[3]).toMatchObject({ status: 304 });
    expect(sent[3]?.tag).not.toBe(sent[1]?.tag);
    expect(fourth.value).toBe(third.value);
    // A person's press (Try again) is a plain whole read with no tag.
    const pressed = await fetchContext(client, 'lead', 'self', { fresh: false, press: true });
    expect(sent.at(-1)).toMatchObject({ kind: 'call', tag: undefined, status: 200 });
    expect(pressed.unchanged).toBe(false);
    await h.stop();
  });
});

describe('Pack held read over the real daemon half', () => {
  test('whole with its tag, then 304 and the SAME object, then one more line is a new whole answer; breakdown is its own read', async () => {
    const { h, append } = await boot();
    const { client, sent } = carrier(h);
    const first = await fetchPack(client, 'lead');
    expect(sent[0]).toMatchObject({ kind: 'conditional', tag: undefined, status: 200 });
    const second = await fetchPack(client, 'lead');
    expect(sent[1]).toMatchObject({ status: 304 });
    expect(sent[1]?.tag).toBeDefined();
    expect(second).toBe(first);
    append(...MORE);
    const third = await fetchPack(client, 'lead');
    expect(sent[2]).toMatchObject({ status: 200 });
    expect(sent[2]?.tag).toBe(sent[1]?.tag);
    expect(third).not.toBe(first);
    expect(third.wallMs).toBeGreaterThan(first.wallMs);
    expect((await fetchPack(client, 'lead')).wallMs).toBe(third.wallMs);
    expect(sent[3]).toMatchObject({ status: 304 });
    // The breakdown is another held read: its first ask carries no tag, its second is told 304.
    const exact = await fetchPack(client, 'lead', undefined, false, true);
    expect(sent.at(-1)).toMatchObject({ tag: undefined, status: 200 });
    expect(await fetchPack(client, 'lead', undefined, false, true)).toBe(exact);
    expect(sent.at(-1)).toMatchObject({ status: 304 });
    // Try again is whole.
    await fetchPack(client, 'lead', undefined, true);
    expect(sent.at(-1)).toMatchObject({ kind: 'call', tag: undefined, status: 200 });
    await h.stop();
  });
});
