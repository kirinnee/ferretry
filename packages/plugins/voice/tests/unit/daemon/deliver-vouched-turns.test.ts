import { describe, expect, test } from 'bun:test';
import { type DeliverHost, Deliverer } from '../../../daemon/lib/stream/deliver.ts';
import type { SendOptions } from '../../../daemon/lib/stream/send-now.ts';
import { Announcer } from '../../../daemon/lib/stream/announce.ts';
import { createSaid } from '../../../daemon/lib/stream/said.ts';

/**
 * A VOUCH BELONGS TO ITS TURN (the final speaker-lock review, P0-1). The speaker reading that vouches for a turn's stop word is asked once
 * when that turn ends. It used to be ONE value, so a turn that ended before the stop was sent (a TV turn ending inside a wait) replaced
 * it: the stop went plain and queued behind the work it should have ended. Now each turn keeps its own.
 */

const deliverer = () => {
  const sends: { message: string; options: SendOptions | undefined }[] = [];
  const host: DeliverHost = {
    parts: {
      send: async (_ferret, message, _id, options) => {
        sends.push({ message, options });
        return { ok: true };
      },
      mayChat: () => true,
      recordSent: () => undefined,
      clock: { nowMs: () => 0, after: () => () => undefined },
      streamId: 's',
      log: { info: () => undefined },
    },
    announcer: new Announcer(undefined),
    out: { said: createSaid(), onCut: () => () => undefined },
    ended: () => false,
    ferretId: () => 'ferret',
    idle: () => true,
    refuse: () => undefined,
    settle: () => undefined,
  };
  return { sends, deliverer: new Deliverer(host) };
};

describe('the vouch is per turn', () => {
  test('another turn ending before the stop is sent does not take the vouch: the stop is a send-now', async () => {
    const { sends, deliverer: d } = deliverer();
    d.sendNow.vouch(5, true);
    d.sendNow.vouch(6, false); // a TV turn that ended while the stop waited
    await d.deliver('Stop.', 5);
    expect(sends[0]?.options).toEqual({ now: true });
  });

  test('a turn whose reading does not vouch stays plain, whatever another turn holds', async () => {
    const { sends, deliverer: d } = deliverer();
    d.sendNow.vouch(5, true);
    d.sendNow.vouch(6, false);
    await d.deliver('Stop.', 6);
    expect(sends[0]?.options).toBeUndefined();
  });

  test('a turn asked again with no vouch loses only its own', async () => {
    const { sends, deliverer: d } = deliverer();
    d.sendNow.vouch(5, true);
    d.sendNow.vouch(6, true);
    d.sendNow.vouch(5, false);
    await d.deliver('Stop.', 6);
    expect(sends[0]?.options).toEqual({ now: true });
    await d.deliver('Stop.', 5);
    expect(sends[1]?.options).toBeUndefined();
  });
});

describe('a turn that carries its owed stop owns it while it sends (review 3919 round 2)', () => {
  const slow = () => {
    const timers: (() => void)[] = [];
    const sends: { id: string; options: SendOptions | undefined }[] = [];
    const gate = Promise.withResolvers<boolean>();
    const host: DeliverHost = {
      parts: {
        send: async (_ferret, _message, id, options) => {
          sends.push({ id, options });
          return sends.length === 1 && !(await gate.promise) ? { ok: false, code: 'send_refused' } : { ok: true };
        },
        mayChat: () => true,
        recordSent: () => undefined,
        clock: {
          nowMs: () => 0,
          after: (_ms, fn) => {
            timers.push(fn);
            return () => undefined;
          },
        },
        streamId: 's',
        log: { info: () => undefined },
      },
      announcer: new Announcer(undefined),
      out: { said: createSaid(), onCut: () => () => undefined },
      ended: () => false,
      ferretId: () => 'ferret',
      idle: () => true,
      refuse: () => undefined,
      settle: () => undefined,
    };
    const d = new Deliverer(host);
    d.sendNow.vouch(7, true);
    d.alone.now(7); // his vouched stop seen late in turn 7: owed for the bound
    return { d, sends, timers, gate };
  };

  test('the bound firing while the turn’s send is pending sends nothing more: one send-now', async () => {
    const { d, sends, timers, gate } = slow();
    const delivered = d.deliver('use main Stop.', 7);
    expect(sends).toEqual([{ id: 's-7', options: { now: true } }]);
    for (const fire of timers) fire(); // the 1.2 s timer, while the send is still pending
    expect(sends).toHaveLength(1);
    gate.resolve(true);
    await delivered;
    for (const fire of timers) fire();
    expect(sends).toHaveLength(1);
  });

  test('the send fails: the stop is owed again and goes at the bound PLAIN, never a second send-now (round 3)', async () => {
    const { d, sends, timers, gate } = slow();
    const delivered = d.deliver('use main Stop.', 7);
    gate.resolve(false);
    await delivered;
    expect(timers.length).toBeGreaterThan(1); // armed again
    for (const fire of timers) fire();
    await Promise.resolve();
    expect(sends.map(each => each.id)).toEqual(['s-7', 's-stop-7']);
    for (const { id } of sends) expect(id).toMatch(/^[a-z0-9_-]{1,128}$/u); // an id with a colon can name no file
    expect(sends[1]?.options).toBeUndefined(); // the Mailbox may have pressed stop already
  });
});
