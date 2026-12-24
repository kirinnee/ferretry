/**
 * A page that is back before the machine has its transcripts: a device follows `conversation:<id>` over the kernel's REAL
 * `/v1/sync` handler, through the Conversation `tail` feature and its source, over the REAL Tail mirror; the Tail host's far end
 * and Ferrets' word that a ferret's first rows are in are stand-ins (that word has its own tests, `tails-ready.test.ts` of Ferrets).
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
  const asked: string[] = [];
  const late = new Set<string>();
  const tailHost = {
    down: () => false,
    onDown: () => () => undefined,
    ready: async (ferret: string) => {
      asked.push(ferret);
      await first;
    },
    late: (ferret: string) => late.has(ferret),
  };
  return {
    asked,
    late,
    mirror,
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
    expect(daemon.asked).toEqual(['f1']);
    expect(wire.of('sync-gone')).toEqual([]);
    expect(wire.rows()).toEqual(['r2', 'r3']);
  });

  test('a wait that ran out before the first rows is said as gone, never as an empty conversation; asked again, the rows are there', async () => {
    const daemon = startingDaemon(3);
    void daemon.mirror.attach('f1', 'h', '/f1.jsonl'); // attached, and nothing read yet: the host is not linked
    daemon.late.add('f1');
    await daemon.ready();
    const early = await daemon.follow('conversation:f1');
    await daemon.tails();
    daemon.late.delete('f1');
    const again = await daemon.follow('conversation:f1');

    expect(early.frames.map(frame => frame.t)).toEqual(['sync-gone']);
    expect(again.rows()).toEqual(['r1', 'r2', 'r3']);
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
