/**
 * A scripted world's answer queue never arms a REAL retry timer. The pause before a failed answer is tried again is random, so a queue a test
 * leaves behind with a failing answer would fire inside some later test now and then (a different innocent one each time).
 */
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { topicWorld } from '../../support/app/topic-world.ts';

afterEach(() => {
  Math.random = REAL_RANDOM;
});
const REAL_RANDOM = Math.random;

describe('the answer queue of a scripted world', () => {
  it('should arm no timer of its own when the daemon never answers', async () => {
    Math.random = () => 0.06;
    const world = topicWorld();
    world.answer = { status: 0 };
    const armed = spyOn(globalThis, 'setTimeout');
    try {
      const posted = await world.runtime.answers.post(
        (world.runtime as unknown as { readonly daemon: string }).daemon as never,
        { id: 'A2', type: 'choice', title: 'Agenda 2', about: { kind: 'machine' } } as never,
        { route: 'round', body: { etag: 'e1', reply: { type: 'later' } } },
      );
      // The answer never settles (nobody knows whether it landed): let the queue try once and fail, without waiting for an end.
      void posted.outcome.catch(() => undefined);
      for (let turn = 0; turn < 5; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));

      const pauses = armed.mock.calls.map(call => Number(call[1])).filter(ms => ms >= 50);
      expect(pauses).toEqual([]);
    } finally {
      armed.mockRestore();
      world.runtime.answers.outbox.stop();
    }
  });
});
