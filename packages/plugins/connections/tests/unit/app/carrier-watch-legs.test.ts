import type { PluginClient } from '@ferretry/kernel/manifest';
import { expect, test } from 'bun:test';
import { watchCarriers } from '../../../app/lib/carrier-watch.ts';
import { ConnectionStatsLog } from '../../../app/lib/connection-stats.ts';

const RELAY = 'wss://relay-a.example';

/** A client that answers every read with `answer` and says how many reads it was asked. */
const client = (answer: unknown) => {
  const reads: string[] = [];
  const held = {
    call: async (path: string) => {
      reads.push(path);
      return answer;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  return { held, reads };
};

test("the machine's relay legs ride the one read the watch already makes, and nothing reads again to get them", async () => {
  const { held, reads } = client({ carriers: [], relayLegs: [{ url: RELAY, nowMs: 40, medianMs: 36 }] });
  const clock = { at: 1_000_000 };
  const stats = new ConnectionStatsLog({ now: () => clock.at, drops: { snapshot: () => [] } });
  const stop = watchCarriers({ client: held, onAnswer: (_carriers, legs) => stats.heardRelayLegs('d1', legs) });
  await Bun.sleep(10);
  expect(reads).toEqual(['GET /v1/carriers']);
  stats.pinged('d1', 'relay', RELAY);
  clock.at += 30;
  stats.ponged('d1', 'relay', 30, RELAY);
  // Reading and re-reading the figures, a second apart, adds no request.
  expect(stats.read('d1')).toMatchObject({ pingMs: 70, relayLegIncluded: true });
  clock.at += 1_000;
  expect(stats.read('d1').relayLegIncluded).toBe(true);
  expect(reads).toHaveLength(1);
  stop();
});

test('an answer with no legs (an older daemon) delivers an empty list', async () => {
  const { held } = client({ carriers: [] });
  const seen: unknown[] = [];
  const stop = watchCarriers({ client: held, onAnswer: (_carriers, legs) => void seen.push(legs) });
  await Bun.sleep(10);
  expect(seen).toEqual([[]]);
  stop();
});
