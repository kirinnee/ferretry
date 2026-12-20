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
