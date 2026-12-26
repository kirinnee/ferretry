import { describe, expect, test } from 'bun:test';
import { TOPIC_ROUTE_KEYS } from '@ferretry/core-asks/contract/v2';
import daemon from '../../daemon/index.ts';

const keys = TOPIC_ROUTE_KEYS;
const call = {} as never;

describe('the Topics daemon half', () => {
  test('mounts the very handlers Asks gave it, one per route', () => {
    const given = Object.fromEntries(keys.map(key => [key, async () => ({ marker: key })])) as never;
    const built = (daemon as unknown as { build: (ctx: unknown) => { routes: Record<string, unknown> } }).build({
      needs: { asks: { topicRoutes: given }, ferrets: {} },
      uses: { conversation: { current: () => undefined } },
      kernel: { state: {}, clock: { now: () => '2026-12-26T20:00:00.000Z' }, log: { warn: () => undefined } },
    });
    for (const key of keys) expect(built.routes[key]).toBe((given as Record<string, unknown>)[key]);
  });
  test('an Asks with no such handlers mounts routes that answer 503, never a throw at build', async () => {
    const built = (
      daemon as unknown as { build: (ctx: unknown) => { routes: Record<string, (c: never) => Promise<unknown>> } }
    ).build({
      needs: { asks: {}, ferrets: {} },
      uses: { conversation: { current: () => undefined } },
      kernel: { state: {}, clock: { now: () => '2026-12-26T20:00:00.000Z' }, log: { warn: () => undefined } },
    });
    for (const key of keys) {
      const refused = await (built.routes[key] as (c: never) => Promise<unknown>)(call).catch(
        (error: unknown) => error,
      );
      expect(refused).toMatchObject({ status: 503, message: 'topics are not available on this build' });
    }
  });
});
