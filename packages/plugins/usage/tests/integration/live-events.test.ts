/**
 * AUTO LIVE over the real daemon half: the real routes, the real Conversation reader over a transcript file, the daemon's own
 * `usage-live` job and the event it publishes, and the app's own loop (`PacedLoop`, `fetchContext`) reading through a client that
 * hears that event. Only the carrier between them is a few lines (the same as held-reads-real-daemon.test.ts).
 *
 * What is asked: nobody looking, nothing said; a page read starts the look; one more line in the transcript is ONE empty event
 * (no id, strict), never more than one per 2.5 s; the open page shows the new line within 3 s of it; with the event feed cut the
 * timer shows it instead; the look ends 90 s after the last page read.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { PluginConditionalAnswer, PluginConditionalInit } from '@ferretry/kernel/manifest';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FiguresChanged, type LiveCost } from '../../contract/index.ts';
import {
  CONNECTED_FALLBACK_MS,
  type LoopClock,
  listenFor,
  PacedLoop,
  readOk,
} from '../../app/features/live/paced-loop.ts';
import { fetchContext } from '../../app/features/context/context-api.ts';
import { sameAnswer } from '../../app/features/live/same-answer.ts';
import { fetchPack } from '../../app/features/time/time-api.ts';
import { DaemonCallError, type UsageClient } from '../../app/shell.ts';

// The generated registry's own halves (the real Conversation reader beside the real Usage half): a package's tests reach another
// package only through its contract, and this registry is the one place the daemon's halves meet (real-release.ts).
const { daemonImplementations } = await realDaemonRegistry();
const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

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

async function boot(runners = 1) {
  const fake = new FakeFerrets();
  const id = ferretId('lead');
  const lines: object[] = [...RECORDS];
  const encode = () => new TextEncoder().encode(`${lines.map(r => JSON.stringify(r)).join('\n')}\n`);
  fake.add({ id, harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  // Another ferret that runs (Insights and the cost card look at the running ones) and one that is nobody's business to the lead.
  for (let n = 0; n < runners; n += 1)
    fake.add({
      id: ferretId(n === 0 ? 'runner' : `runner${String(n)}`),
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: stamp(0),
    });
  fake.add({ id: ferretId('other'), harness: 'claude-code', state: 'stopped', login: 'work', createdAt: stamp(0) });
  const ferrets = Object.assign(fake, {
    reading: async (_id: FerretId) =>
      ({
        transcriptBytes: async (): Promise<HarnessTranscriptBytes | undefined> => {
          // A handle on a FILE: what it reads and how big it is are the file's now, as a real one's are (the reader keeps a
          // handle it has opened, so a handle that froze its bytes would show a transcript that never grows).
          const now = () => encode();
          return {
            format: 'claude',
            file: 'invented-file-lead',
            size: now().length,
            mtimeMs: 1,
            ownerCreatedAt: stamp(0),
            spendFromOffset: 0,
            read: async (offset: number, length: number) => now().slice(offset, offset + length),
            stat: async () => ({ size: now().length, mtimeMs: now().length }),
            close: async () => undefined,
          };
        },
      }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const clock = fixedClock(stamp(1_000));
  const h = await testHost({
    plugins: [real('conversation'), real('usage')],
    clock,
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  return { h, clock, append: (...more: object[]) => void lines.push(...more) };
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

const MORE = [
  user(300, 'One more line.'),
  assistant(302, 'req-3', [{ type: 'text', text: 'One more reply.' }], 0, 8_000),
];
const MORE_STILL = [user(400, 'And one more.'), assistant(402, 'req-4', [{ type: 'text', text: 'Reply.' }], 0, 9_000)];

const said = (h: Awaited<ReturnType<typeof boot>>['h']) =>
  h.published.filter(each => each.event === 'usage.figures-changed');

describe('the usage figures event over the real daemon half', () => {
  test('nobody looking: the job says nothing; a page read starts the look, one more line is one empty event, at most one per 2.5 s', async () => {
    const { h, clock, append } = await boot();
    const { client } = carrier(h);
    await h.runJob('usage-live');
    append(...MORE);
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(0);
    // A page reads: from now on the daemon looks at that ferret. The FIRST look is a move (a line may have landed since the page read).
    await fetchContext(client, 'lead', 'self', { fresh: false, press: false });
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(1);
    // The event carries no id, and the contract refuses one.
    expect(said(h)[0]?.payload).toEqual({});
    expect(FiguresChanged.schema.safeParse({}).success).toBe(true);
    expect(FiguresChanged.schema.safeParse({ ferrets: ['lead'] }).success).toBe(false);
    // One more line is one more event.
    await clock.advance(2_600);
    append(...MORE_STILL);
    await fetchContext(client, 'lead', 'self', { fresh: false, press: false });
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(2);
    // Moving again within 2.5 s is not said; after 2.5 s it is, once.
    append(user(500, 'Again.'), assistant(502, 'req-5', [{ type: 'text', text: 'Reply.' }], 0, 9_500));
    await fetchContext(client, 'lead', 'self', { fresh: false, press: false });
    await clock.advance(1_000);
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(2);
    await clock.advance(1_600);
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(3);
    await clock.advance(2_600);
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(3);
    // Nobody reads for 90 s: the look ends, and what moves after is not said.
    await clock.advance(91_000);
    append(user(600, 'Late.'), assistant(602, 'req-6', [{ type: 'text', text: 'Reply.' }], 0, 9_900));
    await h.runJob('usage-live');
    await clock.advance(3_000);
    await h.runJob('usage-live');
    expect(said(h)).toHaveLength(3);
    await h.stop();
  });

  test('a line added to the transcript shows on the open page within 3 s through the event; with the feed cut the timer does it', async () => {
    for (const feedLive of [true, false]) {
      const { h, clock, append } = await boot();
      const { client: base } = carrier(h);
      const listeners = new Set<() => void>();
      let heard = 0;
      const client = {
        ...base,
        subscribe: (_event: unknown, listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        feed: { isLive: () => feedLive, subscribeLive: () => () => undefined },
      } as unknown as UsageClient;
      // The bus: an event the daemon published reaches every listener, as the real feed's would (only while it is live).
      const deliver = () => {
        const events = said(h);
        for (; heard < events.length; heard += 1) if (feedLive) for (const listener of listeners) listener();
      };
      // The loop's time is the daemon's clock, driven by the test.
      const timers: { due: number; run: () => void }[] = [];
      const loopClock: LoopClock = {
        now: () => clock.nowMs(),
        setTimer: (run, delay) => {
          const timer = { due: clock.nowMs() + delay, run };
          timers.push(timer);
          return timer;
        },
        clearTimer: timer => void timers.splice(timers.indexOf(timer as (typeof timers)[number]), 1),
      };
      const reads: number[] = [];
      const shown: { analysis: Awaited<ReturnType<typeof fetchContext>>['value'] }[] = [];
      const page = new PacedLoop({
        fallbackMs: () => (feedLive ? CONNECTED_FALLBACK_MS : 5_000),
        clock: loopClock,
        read: async signal => {
          const { value, unchanged } = await fetchContext(
            client,
            'lead',
            'self',
            { fresh: false, press: false },
            signal,
          );
          reads.push(clock.nowMs());
          shown.push({ analysis: value });
          return readOk(!unchanged, false);
        },
      });
      // Real I/O (the route) answers on real turns of the loop while the clocks here are the test's: let a read finish before time moves.
      const settleIo = async () => {
        for (let n = 0; n < 25; n += 1) await new Promise<void>(resolve => setImmediate(resolve));
      };
      page.start();
      const stopListening = listenFor(client, page);
      await settleIo();
      expect(shown).toHaveLength(1);
      const wind = async (ms: number) => {
        const end = clock.nowMs() + ms;
        for (;;) {
          timers.sort((a, b) => a.due - b.due);
          const next = timers[0];
          const step =
            next === undefined || next.due > end ? end - clock.nowMs() : Math.max(0, next.due - clock.nowMs());
          await clock.advance(step);
          await h.runJob('usage-live');
          deliver();
          await settleIo();
          if (next === undefined || next.due > end) break;
          timers.splice(timers.indexOf(next), 1);
          next.run();
          await settleIo();
        }
      };
      // The page settles on its numbers (three whole reads at most), then a line is added.
      await wind(1_000);
      const before = JSON.stringify(shown.at(-1)?.analysis.kpis);
      const startedAt = clock.nowMs();
      const trace: string[] = [];
      append(...MORE);
      let seenAt: number | undefined;
      for (let at = 0; at < 70_000 && seenAt === undefined; at += 500) {
        await wind(500);
        if (JSON.stringify(shown.at(-1)?.analysis.kpis) !== before) seenAt = clock.nowMs() - startedAt;
      }
      expect(seenAt).toBeDefined();
      trace.push(JSON.stringify({ seenAt, startedAt, reads, told: said(h).map(each => each.event).length }));
      // Through the event: within 3 s. With the feed cut: the timer's 5 s rhythm shows it.
      if (feedLive && (seenAt ?? 0) > 3_000) throw new Error(trace.join(' '));
      if (feedLive) expect(seenAt ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(3_000);
      else expect(seenAt ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(6_000);
      stopListening();
      page.stop();
      await h.stop();
    }
  });

  for (const page of ['context', 'pack'] as const)
    test(`${page} stays open and is read each 30 s for 5 min, every answer "not changed" (304); then a line lands: the page is told within 6 s`, async () => {
      const { h, clock, append } = await boot();
      const { client, sent } = carrier(h);
      const read = async () =>
        page === 'context'
          ? await fetchContext(client, 'lead', 'self', { fresh: false, press: false })
          : await fetchPack(client, 'lead');
      for (let n = 0; n < 10; n += 1) {
        await read();
        for (let second = 0; second < 30; second += 1) {
          await clock.advance(1_000);
          await h.runJob('usage-live');
        }
      }
      await read();
      expect(sent.at(-1)?.status).toBe(304); // the page really heard only "not changed"
      const before = said(h).length;
      append(...MORE);
      for (let second = 0; second < 6; second += 1) {
        await clock.advance(1_000);
        await h.runJob('usage-live');
      }
      await h.stop();
      expect(said(h).length - before).toBeGreaterThanOrEqual(1);
    });

  test('interest is kept only after the read was allowed and the ferret was found: a made-up id and a refused ferret leave nobody watching', async () => {
    const { h, clock } = await boot();
    expect((await h.request('GET', '/v1/ferrets/no-such-ferret/context')).status).toBe(404);
    expect((await h.request('GET', '/v1/ferrets/lead/context', { as: { ferret: 'other' } } as never)).status).toBe(403);
    expect((await h.request('GET', '/v1/ferrets/lead/time/pack', { as: { ferret: 'other' } } as never)).status).toBe(
      403,
    );
    for (let pass = 0; pass < 3; pass += 1) {
      await h.runJob('usage-live');
      await clock.advance(2_600);
    }
    // Nothing was looked at, so nothing was said (and the working ferret's endless "moving" would have been).
    expect(said(h)).toHaveLength(0);
    await h.stop();
  });

  test('the cost card for one ferret (by id or by name) is interest in that ferret', async () => {
    for (const under of ['lead', 'LEAD']) {
      const { h, clock, append } = await boot();
      expect((await h.request('GET', '/v1/usage/cost', { query: { under } })).status).toBe(200);
      await h.runJob('usage-live');
      const first = said(h).length;
      expect(first).toBe(1);
      await clock.advance(2_600);
      append(...MORE);
      await h.runJob('usage-live');
      expect(said(h).length).toBe(first + 1);
      await h.stop();
    }
  });

  test('any read of Insights, and of the cost card with no ferret named, is interest in every running ferret', async () => {
    for (const path of ['/v1/usage/insights', '/v1/usage/cost']) {
      const { h, clock, append } = await boot();
      expect((await h.request('GET', path)).status).toBe(200);
      await h.runJob('usage-live');
      // The first look at the running ferrets is a move; then nothing moves and nothing is said.
      expect(said(h)).toHaveLength(1);
      await clock.advance(2_600);
      await h.runJob('usage-live');
      expect(said(h)).toHaveLength(1);
      // A transcript grows: every running ferret's file did, so the page that looks at all of them is told.
      append(...MORE);
      await clock.advance(2_600);
      await h.runJob('usage-live');
      expect(said(h)).toHaveLength(2);
      await h.stop();
    }
  });

  test('MEASURE: what one open Insights page reads per minute with 60 running ferrets, today and with events', async () => {
    const { h } = await boot(60);
    const answer = await h.request('GET', '/v1/usage/cost');
    expect(answer.status).toBe(200);
    const runningLine = JSON.stringify(answer.json()).length;
    // Today one open Insights page reads about 583 KB a minute (32 requests, docs/insights-refresh.md) and the running line with it.
    // With events the whole read is the same; the running line is read again on an event (and once more 3 s later when the first
    // read found nothing new), but never more than once in 5 s: 12 reads a minute at the most (paced-loop.test.ts proves the loop keeps
    // to it), only while the page is open and ferrets move. Measured with 60 running ferrets: about +0.43 MB on top of the whole
    // read, about +69 % of what one open page reads today. That is the price of a number a few seconds old instead of up to a minute old (daven's reading).
    const whole = 583_000;
    const today = whole + runningLine;
    // The page reads the running line at most 13 times a minute (live-rules.test.tsx proves that count with a daemon that speaks every 2.5 s).
    const added = 13 * runningLine;
    console.log(
      JSON.stringify({
        runningLineBytes: runningLine,
        todayKBPerMinute: today / 1000,
        withEventsKBPerMinuteAtMost: (today + added) / 1000,
        increase: `${String(Math.round((added / today) * 1000) / 10)} %`,
        withoutTheFiveSecondGapItWouldBeKBPerMinute: (today + 24 * runningLine) / 1000,
      }),
    );
    // HARD CEILING with 60 running ferrets: measured 35.6 KB a read, 13 reads = 463 KB; the ceiling is 500 KB a minute (about 8 % margin).
    // A bigger answer, or a bigger share, is red here and a decision for the owner, not a drift.
    expect(added).toBeLessThanOrEqual(500_000);
    await h.stop();
  });

  test('two cost answers a moment apart with nothing written in between say the same (sameAnswer): a field that moves on every read is red here', async () => {
    const { h, clock } = await boot(3);
    const ask = async () => (await h.request('GET', '/v1/usage/cost')).json() as LiveCost;
    // The first asks fill the table; then nothing moves but the clock.
    for (let n = 0; n < 4; n += 1) {
      await ask();
      await clock.advance(3_000);
    }
    const first = await ask();
    await clock.advance(3_000);
    const second = await ask();
    expect(second.computedAt).not.toBe(first.computedAt);
    expect(sameAnswer(second, first)).toBe(true);
    await h.stop();
  });

  test('MEASURE: messages a minute that reach a device showing only a chat: at most 24 while a usage page reads, none when none does', async () => {
    const { h, clock, append } = await boot(60);
    const { client } = carrier(h);
    const minute = async (): Promise<number> => {
      const before = said(h).length;
      for (let second = 0; second < 60; second += 1) {
        await clock.advance(1_000);
        // Every running ferret writes a line every second: the worst a machine can do.
        append(
          user(1_000 + second * 2, 'Line.'),
          assistant(1_001 + second * 2, `req-m${String(second)}`, [{ type: 'text', text: 'Reply.' }], 0, 5_000),
        );
        await h.runJob('usage-live');
      }
      return said(h).length - before;
    };
    // No usage page has read: nothing is said.
    expect(await minute()).toBe(0);
    // A page reads (every 60 s, as its timer does) while ferrets move.
    await fetchContext(client, 'lead', 'self', { fresh: false, press: false });
    expect((await h.request('GET', '/v1/usage/cost')).status).toBe(200);
    const withPage = await minute();
    console.log(JSON.stringify({ messagesPerMinuteWithAUsagePageOpen: withPage, messagesPerMinuteWithNone: 0 }));
    expect(withPage).toBeLessThanOrEqual(24);
    expect(withPage).toBeGreaterThan(0);
    await h.stop();
  });
});
