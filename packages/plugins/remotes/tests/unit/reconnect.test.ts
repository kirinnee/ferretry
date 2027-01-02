import { describe, expect, test } from 'bun:test';
import { KeyFileError } from '../../agent/key-file.ts';
import type { LinkEnd, RunningLink } from '../../agent/link.ts';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  STABLE_MS,
  backoffMs,
  stayConnected,
  type StayPorts,
} from '../../agent/reconnect.ts';

describe('the backoff schedule', () => {
  test('doubles from the base, is capped, and jitters inside its upper half', () => {
    // random 1 is the top of each window, random 0 the bottom.
    const tops = [0, 1, 2, 3, 4, 5, 6, 7, 20, 99].map(attempt => backoffMs(attempt, 1));
    expect(tops).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 60_000]);
    expect(backoffMs(0, 0)).toBe(BACKOFF_BASE_MS / 2);
    expect(backoffMs(9, 0)).toBe(BACKOFF_CAP_MS / 2);
    for (const random of [0, 0.25, 0.5, 0.99, 1]) {
      const wait = backoffMs(3, random);
      expect(wait).toBeGreaterThanOrEqual(4_000);
      expect(wait).toBeLessThanOrEqual(8_000);
    }
  });

  test('a stray random value cannot leave the window', () => {
    expect(backoffMs(2, -5)).toBe(2_000);
    expect(backoffMs(2, 9)).toBe(4_000);
  });
});

/** A loop whose dials are scripted: each entry is how that link ends, or a dial that fails. */
function loop(script: readonly (LinkEnd | Error)[], onSleep?: (stop: AbortController) => void) {
  const waits: number[] = [];
  const said: string[] = [];
  let dials = 0;
  const stop = new AbortController();
  const ports: StayPorts = {
    signal: stop.signal,
    dial: async () => {
      const step = script[dials];
      dials += 1;
      if (step === undefined) {
        stop.abort();
        throw new Error('script over');
      }
      if (step instanceof Error) throw step;
      const link: RunningLink = {
        ended: Promise.resolve(step),
        leave: () => undefined,
        send: () => undefined,
        queued: () => 0,
      };
      return link;
    },
    sleep: async delay => {
      waits.push(delay);
      onSleep?.(stop);
    },
    random: () => 1,
    say: line => void said.push(line),
  };
  return { ports, waits, said, dials: () => dials, stop };
}

const dropped = (upMs = 0, code?: number): LinkEnd => ({
  welcomed: upMs > 0,
  upMs,
  reason: 'the connection was lost',
  ...(code === undefined ? {} : { code }),
});

describe('staying connected', () => {
  test('a drop dials again, with a longer wait each time it fails', async () => {
    const run = loop([dropped(), new Error('no network'), dropped(), dropped()]);
    expect((await stayConnected(run.ports)).kind).toBe('stopped');
    expect(run.waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(run.said[1]).toContain('no network');
  });

  test('a link that stayed up long enough starts the schedule over', async () => {
    const run = loop([dropped(), dropped(), dropped(STABLE_MS), dropped()]);
    await stayConnected(run.ports);
    expect(run.waits).toEqual([1_000, 2_000, 1_000, 2_000]);
  });

  test('a link that came up and dropped at once does NOT reset it (a flapping daemon gets slower, not faster)', async () => {
    const run = loop([dropped(), dropped(1_000), dropped(1_000)]);
    await stayConnected(run.ports);
    expect(run.waits.slice(0, 3)).toEqual([1_000, 2_000, 4_000]);
  });

  test('4403 stops for good with a sentence and never dials again', async () => {
    const run = loop([dropped(), dropped(5_000, 4403), dropped()]);
    const end = await stayConnected(run.ports);
    expect(end.kind).toBe('revoked');
    expect(end.sentence).toContain('removed in the app');
    expect(run.dials()).toBe(2);
    expect(run.waits).toEqual([1_000]);
  });

  test("an unusable key file stops it with that file's own sentence (waiting would not fix it)", async () => {
    const run = loop([
      new KeyFileError('/k/identity.json can be read by other users (mode 0644), so the worker will not start.'),
      dropped(),
    ]);
    const end = await stayConnected(run.ports);
    expect(end).toEqual({ kind: 'unusable', sentence: expect.stringContaining('can be read by other users') });
    expect(run.dials()).toBe(1);
    expect(run.waits).toEqual([]);
  });

  test('4409 (another copy took the link) stops too, so two copies never fight', async () => {
    const run = loop([dropped(5_000, 4409), dropped()]);
    const end = await stayConnected(run.ports);
    expect(end.kind).toBe('replaced');
    expect(run.dials()).toBe(1);
  });

  test('other closes (a full daemon, a late hello, a protocol refusal) are retried, not final', async () => {
    const run = loop([dropped(0, 4429), dropped(0, 4408), dropped(0, 4400), dropped(0, 1006)]);
    await stayConnected(run.ports);
    expect(run.dials()).toBe(5);
  });

  test('stopping the worker ends the loop without another dial', async () => {
    const run = loop([dropped()], stop => stop.abort());
    expect((await stayConnected(run.ports)).kind).toBe('stopped');
    expect(run.dials()).toBe(1);
  });

  /** One dial in the test's hand, and a link that stays up until it is left. */
  const held = () => {
    const stop = new AbortController();
    const left: string[] = [];
    let leave = (): void => undefined;
    const ended = new Promise<LinkEnd>(done => {
      leave = () => {
        left.push('left');
        done(dropped(5_000, 1000));
      };
    });
    const link: RunningLink = { ended, leave, send: () => undefined, queued: () => 0 };
    const over = (dial: StayPorts['dial']) =>
      stayConnected({ signal: stop.signal, dial, sleep: async () => undefined, random: () => 1, say: () => undefined });
    return { stop, left, link, over };
  };

  test('stopped while a dial hangs: it ends at once, and a link that still comes of it is left', async () => {
    const { stop, left, link, over } = held();
    let through = (_link: RunningLink): void => undefined;
    const end = over(
      () =>
        new Promise(done => {
          through = done;
        }),
    );
    stop.abort();
    expect((await end).kind).toBe('stopped');
    expect(left).toEqual([]);
    through(link);
    await Promise.resolve();
    await Promise.resolve();
    expect(left).toEqual(['left']);
  });

  test('stopped in the moment a dial is through: the link is left, and its end is waited for', async () => {
    const { stop, left, link, over } = held();
    const end = over(() => {
      const dialled = Promise.resolve(link);
      queueMicrotask(() => stop.abort());
      return dialled;
    });
    expect((await end).kind).toBe('stopped');
    expect(left).toEqual(['left']);
  });
});
