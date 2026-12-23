/**
 * THE WIRING: a page on a quiet ferret gets only "304, nothing changed" answers. That read was allowed (the reach is checked before
 * any tag is compared), so it renews the interest like any other; if it did not, a page left open would stop hearing events after
 * 90 s, and a ferret that starts again would show up to a minute late.
 */
import { describe, expect, test } from 'bun:test';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { ApiResponse, RouteHandler } from '@ferretry/kernel/contract';
import { INTEREST_MS } from '../../../daemon/lib/live/figures-watch.ts';
import { wireLive } from '../../../daemon/lib/live/wiring.ts';

const answer = (status: number): ApiResponse => ({ status, headers: new Map(), body: '' });
const call = (ferret: string): Parameters<RouteHandler>[0] =>
  ({
    params: new Map([['ferretId', ferret]]),
    request: { query: new Map<string, string[]>(), headers: new Headers() },
  }) as never;

function rig() {
  let now = 1_000_000;
  let mark = 's1';
  let told = 0;
  const jobs: (() => Promise<void>)[] = [];
  const live = wireLive({
    kernel: {
      events: {
        publish: () => {
          told += 1;
        },
      },
      jobs: { add: (job: { run: () => Promise<void> }) => jobs.push(job.run) },
    } as never,
    nowMs: () => now,
    ferrets: {
      list: async () => [ferretSummary({ id: 'a', state: 'stopped' })],
      resolve: async () => undefined,
    } as never,
    mark: async () => mark,
  });
  return {
    live,
    told: () => told,
    setMark: (next: string) => {
      mark = next;
    },
    tick: async () => await jobs[0]?.(),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('usage#0 the figures wiring', () => {
  for (const status of [200, 304]) {
    test(`a ${status} answer of a ferret's page keeps the interest: two minutes of them, then a line lands, and the event comes within 4 s`, async () => {
      const r = rig();
      const route = r.live.follow(async () => answer(status));
      await route(call('a'));
      await r.tick(); // the first look
      const first = r.told();
      for (let spent = 0; spent < 2 * 60_000; spent += 30_000) {
        r.advance(30_000);
        await route(call('a'));
        await r.tick();
      }
      expect(INTEREST_MS).toBeLessThan(2 * 60_000);
      const before = r.told();
      expect(before).toBeGreaterThanOrEqual(first);
      r.setMark('s2'); // a line landed
      for (let spent = 0; spent < 4_000; spent += 1_000) {
        r.advance(1_000);
        await r.tick();
      }
      expect(r.told()).toBeGreaterThan(before);
    });
  }

  test('a refused or failed read is no interest', async () => {
    const r = rig();
    const route = r.live.follow(async () => answer(403));
    await route(call('a'));
    r.setMark('s2');
    await r.tick();
    expect(r.told()).toBe(0);
  });
});
