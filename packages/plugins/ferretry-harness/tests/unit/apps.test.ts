import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock, owner, ferret, device } from '@ferretry/kernel/testing';
import { Harnesses, StartDecide } from '@ferretry/core-ferrets/contract';
import { cap } from '@ferretry/core-gate/contract';
import type { Redaction } from '@ferretry/kernel/contract';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import { ferretryHarnessDaemon } from '../../daemon/index.ts';
import manifest from '../../manifest.ts';
import { MAX_APP_BYTES } from '../../contract/index.ts';
import { fakeMcp } from '@ferretry/plugin-mcp/contract/testing';
import type { McpApi, McpScreenUse } from '@ferretry/plugin-mcp/contract';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const HTML = '<!doctype html><title>chart</title><script>1</script>';
const HASH = sha(HTML);
const OTHER = sha('<p>another ferret’s app</p>');

const harnessOwner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  { build: () => ({}) },
);

const appRecord = (hash: string, server = 'charts', seq = 1, serverDigest?: string): AcpRecord => ({
  v: 1,
  at: '2026-12-02T09:00:01.000Z',
  kind: 'app',
  id: 't1',
  seq,
  app: {
    server,
    tool: 'plot',
    resourceUri: 'ui://charts/plot',
    sha256: hash,
    bytes: HTML.length,
    ...(serverDigest === undefined ? {} : { serverDigest }),
  },
});

interface Sent {
  readonly ferret: string;
  readonly method: string;
  readonly params: unknown;
  readonly deadlineMs: number;
}

async function fixture(
  options: {
    records?: Record<string, readonly AcpRecord[]>;
    reply?: Parameters<typeof ok>[0] | { error: { code: number; message: string } };
    noRequest?: boolean;
    secrets?: readonly string[];
    redaction?: Redaction;
    noMcp?: boolean;
    screenPolicy?: McpApi['allowScreen'];
  } = {},
) {
  const sent: Sent[] = [];
  const records = options.records ?? { f1: [appRecord(HASH)], f2: [appRecord(OTHER)] };
  const api: AcpApi = {
    trust: () => undefined,
    trustEnvironment: () => undefined,
    send: async () => 'handed',
    session: async () => 's',
    records: async (id, limit) => (records[id] ?? []).slice(-limit),
    written: async () => undefined,
    recordFile: async (ferret: string) => `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
    draft: () => undefined,
    ...(options.noRequest === true
      ? {}
      : {
          async request(id, method, params, deadlineMs) {
            sent.push({ ferret: id, method, params, deadlineMs });
            const reply = options.reply;
            if (typeof reply === 'object' && reply !== null && 'error' in reply)
              return err(reply.error as { code: number; message: string });
            return ok(reply ?? { content: [{ type: 'text', text: 'plotted' }] });
          },
        }),
  };
  const host = await testHost({
    // The agent itself, offered: what it does while it is held back is held-back.test.ts.
    plugins: [harnessOwner, ferretryHarnessDaemon(true)],
    clock: fixedClock('2026-12-02T09:00:00Z'),
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    uses: {
      mcp: options.noMcp
        ? undefined
        : { ...fakeMcp(), allowScreen: options.screenPolicy ?? (async () => ({ allowed: true as const })) },
      logins: {},
      acp: api,
      ferrets: {
        get: async (id: string) =>
          id === 'f1'
            ? ({ id, harness: 'ferretry-free' } as never)
            : id === 'f2'
              ? ({ id, harness: 'ferretry-strict' } as never)
              : id === 'f3'
                ? ({ id, harness: 'claude-code' } as never)
                : undefined,
      },
    },
  });
  host.putRoot('agent-homes', `ferretry-free/f1/apps/${HASH}.html`, HTML);
  host.putRoot('agent-homes', `ferretry-strict/f2/apps/${OTHER}.html`, '<p>another ferret’s app</p>');
  return { host, sent };
}

const get = (hash: string, id = 'f1') => `/v1/ferrets/${id}/apps/${hash}`;
const post = (hash: string, id = 'f1') => `/v1/ferrets/${id}/apps/${hash}/call`;
type TestHost = Awaited<ReturnType<typeof fixture>>['host'];
/** An idempotent route refuses a call without `x-fy-request-id`: every call is its own logical request unless a test names the id. */
const ids = (function* () {
  for (let next = 1; ; next += 1) yield `call-${next}`;
})();
const send = (
  host: TestHost,
  path: string,
  init: Parameters<TestHost['request']>[2] = {},
  id = String(ids.next().value),
) => host.request('POST', path, { ...init, headers: { 'x-fy-request-id': id, ...(init.headers ?? {}) } });
const toolCall = { method: 'tools/call', params: { name: 'plot', arguments: { n: 3 } } };

describe('the declared routes', () => {
  test('both are a person’s fleet.use, never unlock-exempt, never open to a ferret or the warden', () => {
    const routes = manifest.actions?.routes ?? [];
    const keys = routes.map(route => route.key);
    expect(keys).toEqual(['GET /v1/ferrets/:ferretId/apps/:sha256', 'POST /v1/ferrets/:ferretId/apps/:sha256/call']);
    for (const route of routes) {
      expect(route.capability).toEqual(cap('fleet', 'use'));
      expect(route.minimum).toBe('operator');
      expect(route.caller).toBe('person');
      expect(route.noStore).toBe(true);
      expect(route.unlockExempt).toBeUndefined();
      expect(route.privilegedOnly).toBeUndefined();
      expect(route.wardenRemedy).toBeUndefined();
      expect(route.door).toBeUndefined();
    }
    // The call is audited as its own kind and its body is masked; the read is a read.
    expect(routes[1]?.audit).toEqual({ record: expect.anything() });
    expect(routes[1]?.guard).toBe('secrets');
  });

  test('the read is naturally idempotent by definition; the call is NOT, so it keeps a receipt and names the audit read', () => {
    const routes = manifest.actions?.routes ?? [];
    expect(routes[0]?.idempotent).toBeUndefined();
    expect(routes[0]?.naturallyIdempotent).toBeUndefined();
    expect(routes[1]?.naturallyIdempotent).toBeUndefined();
    expect(routes[1]?.idempotent).toEqual({ via: 'kernel', reconcile: 'GET /v1/audit' });
    expect(routes[1]?.idempotent?.reconcile.startsWith('GET ')).toBe(true);
  });
});

describe('GET an app', () => {
  test('serves the stored HTML as JSON data, nosniff and never as a page', async () => {
    const { host } = await fixture();
    const answer = await host.request('GET', get(HASH), { as: owner() });
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ html: HTML });
    expect(answer.headers.get('content-type')).toContain('application/json');
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(answer.headers.get('cache-control')).toBe('no-store');
    await host.stop();
  });

  test('carries the server digest of this ferret’s own record of the app, and none when the record has none', async () => {
    const digest = 'f'.repeat(64);
    const withDigest = await fixture({ records: { f1: [appRecord(HASH, 'charts', 1, digest)] } });
    const answer = await withDigest.host.request('GET', get(HASH), { as: owner() });
    expect(answer.json()).toEqual({ html: HTML, serverDigest: digest });
    await withDigest.host.stop();
    const without = await fixture();
    expect((await without.host.request('GET', get(HASH), { as: owner() })).json()).toEqual({ html: HTML });
    await without.host.stop();
  });

  test('a file whose bytes do not hash to its name is refused, and its bytes are not in the answer', async () => {
    const { host } = await fixture();
    host.putRoot('agent-homes', `ferretry-free/f1/apps/${OTHER}.html`, '<script>stolen()</script>');
    const answer = await host.request('GET', get(OTHER), { as: owner() });
    expect(answer.status).toBe(422);
    expect(answer.json()).toMatchObject({ code: 'app_hash_mismatch' });
    expect(answer.body).toContain('This screen is not the one you approved.');
    expect(answer.body).not.toContain('stolen');
    await host.stop();
  });

  test('another ferret’s app is a plain not-found, and the owner of it still reads it', async () => {
    const { host } = await fixture();
    const wrong = await host.request('GET', get(OTHER, 'f1'), { as: owner() });
    expect(wrong.status).toBe(404);
    expect(wrong.json()).toMatchObject({ code: 'app_not_found' });
    expect(wrong.body).not.toContain('another ferret');
    expect((await host.request('GET', get(OTHER, 'f2'), { as: owner() })).status).toBe(200);
    // A hash is never a path: no spelling reaches a file outside `apps/` or another ferret's home.
    for (const spelling of [`..%2Ff2%2Fapps%2F${OTHER}`, '../x', OTHER.toUpperCase(), OTHER.slice(1), `${HASH}.html`])
      expect((await host.request('GET', get(spelling), { as: owner() })).status).toBeOneOf([400, 404]);
    expect((await host.request('GET', get(HASH, '..%2Ff2'), { as: owner() })).status).toBeOneOf([400, 404]);
    await host.stop();
  });

  test('an app is read from the home of the harness key the ferret runs on, and from no other key', async () => {
    const { host } = await fixture();
    // f2 runs on ferretry-strict: its app is under that key, and the free key's folder for f2 is never looked in.
    expect(((await host.request('GET', get(OTHER, 'f2'), { as: owner() })).json() as { html: string }).html).toBe(
      '<p>another ferret’s app</p>',
    );
    host.putRoot('agent-homes', `ferretry-free/f2/apps/${HASH}.html`, HTML);
    expect((await host.request('GET', get(HASH, 'f2'), { as: owner() })).status).toBe(404);
    await host.stop();
  });

  test('a ferret on another harness has no Ferretry apps, even a file planted under a Ferretry key', async () => {
    const { host } = await fixture();
    host.putRoot('agent-homes', `ferretry-free/f3/apps/${HASH}.html`, HTML);
    const answer = await host.request('GET', get(HASH, 'f3'), { as: owner() });
    expect(answer.status).toBe(404);
    expect(answer.json()).toMatchObject({ code: 'app_not_found' });
    await host.stop();
  });

  test('a ferret that does not exist, and an app that is not there, are not found', async () => {
    const { host } = await fixture();
    expect((await host.request('GET', get(HASH, 'nobody'), { as: owner() })).status).toBe(404);
    expect((await host.request('GET', get(sha('missing')), { as: owner() })).status).toBe(404);
    await host.stop();
  });

  test('a file larger than an app may be is refused on its size', async () => {
    const edge = 'y'.repeat(MAX_APP_BYTES);
    const { host } = await fixture({ records: { f1: [appRecord(sha(edge))] } });
    const big = 'x'.repeat(MAX_APP_BYTES + 1);
    host.putRoot('agent-homes', `ferretry-free/f1/apps/${sha(big)}.html`, big);
    const answer = await host.request('GET', get(sha(big)), { as: owner() });
    expect(answer.status).toBe(413);
    expect(answer.json()).toMatchObject({ code: 'app_too_large' });
    // One byte under is served: the bound is on the file, not on a round number.
    host.putRoot('agent-homes', `ferretry-free/f1/apps/${sha(edge)}.html`, edge);
    expect((await host.request('GET', get(sha(edge)), { as: owner() })).status).toBe(200);
    await host.stop();
  });

  test('a link in the apps folder is never followed', async () => {
    const { host } = await fixture();
    const target = sha('link');
    host.putRootLink('agent-homes', `ferretry-free/f1/apps/${target}.html`);
    expect((await host.request('GET', get(target), { as: owner() })).status).toBe(404);
    await host.stop();
  });

  test('a ferret asking is refused as owner-only, and a device needs the fleet grant', async () => {
    const { host } = await fixture();
    expect((await host.request('GET', get(HASH), { as: ferret('f1') })).status).toBe(403);
    expect((await host.request('GET', get(HASH), { as: device('phone', ['terminal']) })).status).toBe(403);
    expect((await host.request('GET', get(HASH), { as: device('phone', ['fleet.use']) })).status).toBe(200);
    await host.stop();
  });
});

describe('POST an app’s call, exactly once per request id', () => {
  test('a repeat of the same id is answered from the receipt and never reaches the agent (the tool does not run twice)', async () => {
    const { host, sent } = await fixture();
    const first = await send(host, post(HASH), { as: owner(), body: toolCall }, 'one-id');
    const again = await send(host, post(HASH), { as: owner(), body: toolCall }, 'one-id');
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.json()).toEqual({ ...first.json<object>(), replayed: true });
    expect(again.headers.get('x-fy-replayed')).toBe('true');
    expect(sent).toHaveLength(1);
    // A new id is a new call.
    await send(host, post(HASH), { as: owner(), body: toolCall }, 'another-id');
    expect(sent).toHaveLength(2);
    await host.stop();
  });

  test('the same id with another body is refused and runs nothing; a call with no id is refused before the agent', async () => {
    const { host, sent } = await fixture();
    await send(host, post(HASH), { as: owner(), body: toolCall }, 'reused');
    const other = await send(
      host,
      post(HASH),
      { as: owner(), body: { method: 'resources/read', params: { uri: 'ui://x' } } },
      'reused',
    );
    expect(other.status).toBe(422);
    const bare = await host.request('POST', post(HASH), { as: owner(), body: toolCall });
    expect(bare.status).toBe(400);
    expect(bare.json<{ code?: string }>().code).toBe('missing_request_id');
    expect(sent).toHaveLength(1);
    await host.stop();
  });
});

describe('POST an app’s call', () => {
  test('forwards one call to the ferret’s agent, naming the hash and the app record’s server, and answers the masked result', async () => {
    const { host, sent } = await fixture({
      reply: { content: [{ type: 'text', text: 'token hunter2 plotted' }], structuredContent: { hunter2: 'hunter2' } },
      secrets: ['hunter2'],
    });
    const answer = await send(host, post(HASH), { as: owner(), body: toolCall });
    expect(answer.status).toBe(200);
    expect(sent).toEqual([
      {
        ferret: 'f1',
        method: '_ferretry/app_call',
        params: { sha256: HASH, server: 'charts', method: 'tools/call', params: toolCall.params },
        deadlineMs: 120_000,
      },
    ]);
    expect(answer.body).not.toContain('hunter2');
    expect(answer.json()).toEqual({
      result: {
        content: [{ type: 'text', text: 'token ******* plotted' }],
        structuredContent: { '*******': '*******' },
      },
      tool: 'plot',
    });
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    await host.stop();
  });

  test('CORE-4c-3: the result is masked through textAsync with the sync text’s answer (keys too), and never asks the sync text for a large one (cap MAX_APP_CALL_BYTES 4 MiB, contract/ids.ts)', async () => {
    const reply = (filler: string) => ({
      content: [{ type: 'text', text: `token ${SECRET} ${filler}` }],
      structuredContent: { [SECRET]: SECRET },
    });
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const old = await fixture({ redaction: standIn(gauges.sync, false), reply: reply('end') });
    const now = await fixture({ redaction: standIn(gauges.sliced, true), reply: reply('end') });
    const before = await send(old.host, post(HASH), { as: owner(), body: toolCall });
    const after = await send(now.host, post(HASH), { as: owner(), body: toolCall });
    expect(after.status).toBe(200);
    expect(after.json()).toEqual(before.json());
    expect(after.body).not.toContain(SECRET);
    expect(after.body).toContain(MASKED);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);
    const large = await fixture({ redaction: standIn(gauges.sliced, true), reply: reply('y'.repeat(256 * 1024)) });
    expect((await send(large.host, post(HASH), { as: owner(), body: toolCall })).status).toBe(200);
    expect(gauges.sliced.big).toBe(0);
    for (const f of [old, now, large]) await f.host.stop();
  }, 60_000);

  test('a resource read is ui:// only, and the caller can never name a server (strict body)', async () => {
    const { host, sent } = await fixture();
    const read = await send(host, post(HASH), {
      as: owner(),
      body: { method: 'resources/read', params: { uri: 'ui://charts/plot' } },
    });
    expect(read.status).toBe(200);
    expect(sent[0]?.params).toMatchObject({ sha256: HASH, method: 'resources/read' });
    for (const uri of ['file:///etc/passwd', 'https://example.com/x', 'UI://x', ' ui://x'])
      expect(
        (await send(host, post(HASH), { as: owner(), body: { method: 'resources/read', params: { uri } } })).status,
      ).toBe(400);
    for (const body of [
      { ...toolCall, server: 'other' },
      { method: 'tools/call', params: { name: 'plot', server: 'other' } },
      { method: 'tools/call', params: { arguments: {} } },
      { method: 'sampling/createMessage', params: {} },
      { method: 'tools/call', params: { name: 'x'.repeat(201) } },
      [],
      'text',
    ])
      expect((await send(host, post(HASH), { as: owner(), body })).status).toBe(400);
    expect(sent).toHaveLength(1);
    await host.stop();
  });

  test('sends the server the app’s own record names (the newest record wins), and names the tool, not the arguments, in the answer', async () => {
    const { host, sent } = await fixture({
      records: { f1: [appRecord(HASH, 'charts', 1), appRecord(HASH, 'maps', 2)] },
    });
    const called = await send(host, post(HASH), { as: owner(), body: toolCall });
    expect(called.status).toBe(200);
    expect(sent[0]?.params).toMatchObject({ sha256: HASH, server: 'maps' });
    expect(called.json()).toMatchObject({ tool: 'plot' });
    expect(called.body).not.toContain('"n":3');
    const read = await send(host, post(HASH), {
      as: owner(),
      body: { method: 'resources/read', params: { uri: 'ui://maps/plot' } },
    });
    expect(read.json()).not.toHaveProperty('tool');
    expect(sent[1]?.params).toMatchObject({ server: 'maps' });
    await host.stop();
  });

  test('an app that is not this ferret’s is refused before the agent hears of it', async () => {
    const { host, sent } = await fixture();
    const wrong = await send(host, post(OTHER, 'f1'), { as: owner(), body: toolCall });
    expect(wrong.status).toBe(404);
    expect(wrong.json()).toMatchObject({ code: 'app_not_found' });
    expect((await send(host, post(HASH, 'nobody'), { as: owner(), body: toolCall })).status).toBe(404);
    // The hash is on disk in f1's home but f1's record never named it: not an app of f1's to call.
    host.putRoot('agent-homes', `ferretry-free/f1/apps/${OTHER}.html`, '<p>another ferret’s app</p>');
    expect((await send(host, post(OTHER, 'f1'), { as: owner(), body: toolCall })).status).toBe(404);
    expect(sent).toEqual([]);
    // f2's own record does name it, and the call goes to f2.
    expect((await send(host, post(OTHER, 'f2'), { as: owner(), body: toolCall })).status).toBe(200);
    expect(sent.map(call => call.ferret)).toEqual(['f2']);
    await host.stop();
  });

  test('an oversize call is refused before it is parsed, and so is an oversize answer', async () => {
    const { host, sent } = await fixture();
    const big = await send(host, post(HASH), {
      as: owner(),
      body: { method: 'tools/call', params: { name: 'plot', arguments: { blob: 'x'.repeat(1024 * 1024) } } },
    });
    expect(big.status).toBe(413);
    expect(sent).toEqual([]);
    const huge = await fixture({ reply: { text: 'y'.repeat(10 * 1024 * 1024 + 1) } });
    const refused = await send(huge.host, post(HASH), { as: owner(), body: toolCall });
    expect(refused.status).toBe(502);
    expect(refused.json()).toMatchObject({ code: 'app_call_too_large' });
    expect(refused.body).not.toContain('yyyy');
    await host.stop();
    await huge.host.stop();
  });

  test('non-text values of an answer pass through, and an answer that is not JSON is refused as one that cannot be passed on', async () => {
    const plain = await fixture({ reply: { n: 3, ok: true, none: null } });
    const passed = await send(plain.host, post(HASH), { as: owner(), body: toolCall });
    expect(passed.json()).toMatchObject({ result: { n: 3, ok: true, none: null } });
    const odd = await fixture({ reply: { n: 1n } });
    const refused = await send(odd.host, post(HASH), { as: owner(), body: toolCall });
    expect(refused.status).toBe(502);
    expect(refused.json()).toMatchObject({ code: 'app_call_too_large' });
    await plain.host.stop();
    await odd.host.stop();
  });

  test('an agent’s failure is a fixed sentence, never the agent’s own words', async () => {
    const failed = await fixture({ reply: { error: { code: -32000, message: 'secret sk-live-123 leaked' } } });
    const answer = await send(failed.host, post(HASH), { as: owner(), body: toolCall });
    expect(answer.status).toBe(502);
    expect(answer.json()).toMatchObject({ code: 'app_call_failed' });
    expect(answer.body).not.toContain('sk-live');
    const unknown = await fixture({ reply: { error: { code: -32601, message: 'Method not found' } } });
    expect((await send(unknown.host, post(HASH), { as: owner(), body: toolCall })).status).toBe(501);
    const none = await fixture({ noRequest: true });
    expect((await send(none.host, post(HASH), { as: owner(), body: toolCall })).status).toBe(503);
    for (const f of [failed, unknown, none]) await f.host.stop();
  });

  test('a ferret asking is refused, and a device needs the fleet grant', async () => {
    const { host, sent } = await fixture();
    expect((await send(host, post(HASH), { as: ferret('f1'), body: toolCall })).status).toBe(403);
    expect((await send(host, post(HASH), { as: device('phone', ['browser']), body: toolCall })).status).toBe(403);
    expect(sent).toEqual([]);
    expect((await send(host, post(HASH), { as: device('phone', ['fleet.use']), body: toolCall })).status).toBe(200);
    await host.stop();
  });
});

test('missing, throwing or refusing screen policy releases no bytes and runs no app call', async () => {
  for (const options of [
    { noMcp: true },
    {
      screenPolicy: async () => {
        throw new Error('fixture unavailable');
      },
    },
    { screenPolicy: async () => ({ allowed: false as const, reason: 'This screen is not the one you approved.' }) },
  ]) {
    const w = await fixture(options);
    try {
      const read = await w.host.request('GET', get(HASH), { as: owner() });
      expect(read.status).toBe(409);
      expect(read.body).not.toContain(HTML);
      expect(
        (
          await send(w.host, post(HASH), {
            as: owner(),
            body: { method: 'tools/call', params: { name: 'plot', arguments: {} } },
          })
        ).status,
      ).toBe(409);
      expect(w.sent).toEqual([]);
    } finally {
      await w.host.stop();
    }
  }
});

test('the screen policy checks precisely the bytes served, with no second read after the yes', async () => {
  let host: TestHost | undefined;
  const seen: McpScreenUse[] = [];
  const w = await fixture({
    screenPolicy: async use => {
      seen.push(use);
      host?.putRoot('agent-homes', `ferretry-free/f1/apps/${HASH}.html`, '<p>changed after the check</p>');
      return { allowed: true };
    },
  });
  host = w.host;
  try {
    const answer = await host.request('GET', get(HASH), { as: owner() });
    expect(answer.status).toBe(200);
    expect(answer.json()).toMatchObject({ html: HTML });
    expect(seen[0]).toMatchObject({ ferretId: 'f1', server: 'charts', html: HTML, sha256: HASH });
  } finally {
    await host.stop();
  }
});

test('UTF-8 byte order marks survive decoding, so the checked and returned screen still has its original hash', async () => {
  const html = '\uFEFF<h1>Chart</h1>';
  const hash = sha(html);
  const w = await fixture({ records: { f1: [appRecord(hash)] } });
  w.host.putRoot('agent-homes', `ferretry-free/f1/apps/${hash}.html`, html);
  try {
    expect((await w.host.request('GET', get(hash), { as: owner() })).json()).toMatchObject({ html });
  } finally {
    await w.host.stop();
  }
});
