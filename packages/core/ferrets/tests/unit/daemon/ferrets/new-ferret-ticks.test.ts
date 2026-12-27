import { describe, expect, test } from 'bun:test';
import { StartOptionsSchema } from '../../../../contract/index.ts';
import { QueuedStartSchema } from '../../../../contract/state/start-queue.state.ts';
import { queuedOf } from '../../../../daemon/lib/ferrets/start-line.ts';
import { parseStartBody } from '../../../../daemon/lib/ferrets/wire.ts';

describe('the New ferret ticks in a start', () => {
  test('a start naming one key alone is taken: the other two are not said, so they stay on', () => {
    expect(StartOptionsSchema.safeParse({ modes: { work: false } }).success).toBe(true);
    const body = parseStartBody({ folder: '/work/one', mode: 'interactive', modes: { work: false } });
    expect(body.options?.modes).toEqual({ work: false });
  });

  test('a made-up mode is refused', () => {
    expect(StartOptionsSchema.safeParse({ modes: { sparkle: false } }).success).toBe(false);
  });
});

// A GUARD, not a case that can happen today: only an agent's helper waits in the line (`queueableFor`) and a helper takes no ticks, so no route reaches
// a waiting start with ticks. The queue keeps none anyway, so the day a page start may wait too, a release cannot write them over a press made meanwhile.
describe('a start that waits in the line keeps no ticks', () => {
  test('the queue holds the request without them, so a release cannot write them over a press made meanwhile', () => {
    const request = {
      by: 'owner',
      folder: '/work/one',
      options: { mode: 'interactive', modes: { work: false, topics: true }, title: 'x' },
    } as never;
    const queued = queuedOf(
      'ada',
      request,
      { kind: 'person' } as never,
      {},
      'load',
      '2026-12-26T20:00:00.000Z',
      undefined,
    );
    expect(queued.request.options).toEqual({ mode: 'interactive', title: 'x' });
    expect(QueuedStartSchema.safeParse(queued).success).toBe(true);
  });

  test('the stored form refuses a request that still holds them', () => {
    const queued = queuedOf(
      'ada',
      { by: 'owner', folder: '/work/one' } as never,
      { kind: 'person' } as never,
      {},
      'load',
      '2026-12-26T20:00:00.000Z',
      undefined,
    );
    expect(
      QueuedStartSchema.safeParse({ ...queued, request: { ...queued.request, options: { modes: { work: false } } } })
        .success,
    ).toBe(false);
  });
});
