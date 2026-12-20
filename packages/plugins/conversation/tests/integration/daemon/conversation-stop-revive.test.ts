/**
 * A stop and a revive never leave an open chat without a word (FT-14, review blocker 2): a device follows a ferret's
 * `conversation:<id>` over the kernel's REAL `/v1/sync` handler, through the Conversation `tail` feature and its source, over the
 * REAL Tail mirror and its REAL window (only the Tail host's far end is a stand-in). The ferret stops and the last row it wrote
 * arrives; it is revived and the next row arrives on the same stream: no hole, no repeat, no second page, no `sync-gone`.
 */
import { describe, expect, test } from 'bun:test';
import { fixedClock, settle } from '@ferretry/kernel/testing';
import { createTailMirror } from '../../../../../core/ferrets/tail/lib/mirror.ts';
import { syncSocket } from '../../support/sync-wire.ts';
import { contributions } from '../../support/tail-source.ts';
import { nextRequestId, tailHostPeer } from '../../support/tail-host-peer.ts';

const rows = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);
const turns = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await settle();
};

async function rig(written: number) {
  const mirror = createTailMirror({ newId: nextRequestId, clock: fixedClock() });
  const host = tailHostPeer({ f1: written });
  await mirror.link(host.peer);
  await mirror.attach('f1', 'h', '/f1.jsonl');
  const socket = syncSocket(
    contributions((ferret: string) => mirror.view(ferret)),
    'conversation:f1',
  );
  return { mirror, host, ...socket };
}

describe('a followed conversation over a stop and a revive, through the real mirror', () => {
  test('the last row written before the stop arrives, then the next row after the revive, once each', async () => {
    const r = await rig(3);
    const device = await r.connect();
    device.subscribe();
    expect(device.wire.rows()).toEqual(rows(1, 3));

    r.host.head.f1 = 5; // written while the host settled the tap at the stop, after the live stream stopped carrying it
    await r.mirror.detach('f1');
    await turns();
    expect(device.wire.rows()).toEqual(rows(1, 5));

    r.host.head.f1 = 7; // the revived ferret speaks
    await r.mirror.attach('f1', 'h', '/f1.jsonl');
    await turns();

    expect(device.wire.rows()).toEqual(rows(1, 7));
    expect(device.wire.of('sync-reset')).toHaveLength(1);
    expect(device.wire.of('sync-gone')).toHaveLength(0);
    expect(r.host.calls.filter(call => call === 'tails.detach')).toHaveLength(1);
  });

  test('a device that was away over the stop resumes by version and is sent only what it lacks', async () => {
    const r = await rig(3);
    const first = await r.connect();
    first.subscribe();
    first.close();
    // Nobody follows the window now, so the stop drops it; the revive builds it again from the host’s log.
    r.host.head.f1 = 5;
    await r.mirror.detach('f1');
    expect(r.mirror.view('f1')).toBeUndefined();
    r.host.head.f1 = 6;
    await r.mirror.attach('f1', 'h', '/f1.jsonl');
    await turns();

    const again = await r.connect();
    again.subscribe({ epoch: 1, seq: 3 });
    expect(again.wire.of('sync-reset')).toHaveLength(0);
    expect(again.wire.rows()).toEqual(rows(4, 6));
  });
});
