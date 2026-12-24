/**
 * A page that is back before the machine has its transcripts: a device follows `conversation:<id>` over the kernel's REAL
 * `/v1/sync` handler, through the Conversation `tail` feature and its source, over the REAL Tail mirror; the Tail host's far end
 * and Ferrets' word that its first tails are in are stand-ins (that word has its own tests, `tails-ready.test.ts` of Ferrets).
 * The device is told nothing until then, and then its rows: never `sync-gone`, which would blank the chat.
 */
import { describe, expect, test } from 'bun:test';
import { fixedClock, settle } from '@ferretry/kernel/testing';
import { createTailMirror } from '../../../../../core/ferrets/tail/lib/mirror.ts';
import { syncSocket } from '../../support/sync-wire.ts';
import { nextRequestId, tailHostPeer } from '../../support/tail-host-peer.ts';
import { contributions } from '../../support/tail-source.ts';

const turns = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await settle();
};

/** A daemon that has just started: `f1` has written `written` rows, and no tail is attached yet. */
function startingDaemon(written: number) {
  const mirror = createTailMirror({ newId: nextRequestId, clock: fixedClock() });
  const far = tailHostPeer({ f1: written });
  let say: () => void = () => undefined;
  const first = new Promise<void>(resolve => {
    say = resolve;
  });
  const tailHost = { down: () => false, onDown: () => () => undefined, ready: async () => await first };
  return {
    follow: async (object: string, from?: unknown) => {
      const device = await syncSocket(
        contributions((ferret: string) => mirror.view(ferret), tailHost),
        object,
      ).connect();
      device.subscribe(from);
      await turns();
      return device.wire;
    },
    /** The host is up and the first rows are read. */
    tails: async () => {
      await mirror.link(far.peer);
      await mirror.attach('f1', 'h', '/f1.jsonl');
    },
    ready: async () => {
      say();
      await turns();
    },
  };
}

describe('a conversation followed while the machine is still starting', () => {
  test('nothing is said until the first tails are in, then the rows this page lacks', async () => {
    const daemon = startingDaemon(3);
    const wire = await daemon.follow('conversation:f1', { epoch: 1, seq: 1 });
    await daemon.tails();
    const early = [...wire.frames];
    await daemon.ready();

    expect(early).toEqual([]);
    expect(wire.of('sync-gone')).toEqual([]);
    expect(wire.rows()).toEqual(['r2', 'r3']);
  });

  test('a ferret that has no tail even then is gone, said once', async () => {
    const daemon = startingDaemon(3);
    const wire = await daemon.follow('conversation:f2');
    await daemon.tails();
    const early = [...wire.frames];
    await daemon.ready();

    expect(early).toEqual([]);
    expect(wire.frames.map(frame => frame.t)).toEqual(['sync-gone']);
  });
});
