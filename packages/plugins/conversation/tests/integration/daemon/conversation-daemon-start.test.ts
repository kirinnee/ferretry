/**
 * A page that is back before the machine has its transcripts: a device follows `conversation:<id>` over the kernel's REAL
 * `/v1/sync` handler, through the Conversation `tail` feature and Ferrets' REAL tails wiring (roster, supervisor, mirror); only
 * the Tail host's far end is a stand-in. The question comes while the host is still starting. The device is told nothing until
 * the first rows are in, then one page of them: never `sync-gone`, which would blank the chat, and never an empty page.
 */
import { describe, expect, test } from 'bun:test';
import { fixedClock, settle } from '@ferretry/kernel/testing';
import { type TailsDeps, wireTails } from '../../../../../core/ferrets/daemon/modules/tails.ts';
import { syncSocket } from '../../support/sync-wire.ts';
import { tailHostPeer } from '../../support/tail-host-peer.ts';
import { contributions } from '../../support/tail-source.ts';

type HostState = Parameters<Parameters<TailsDeps['kernel']['hosted']['onState']>[1]>[0];

const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await settle();
};

/** A daemon whose one running ferret has written `written` rows, and whose Tail host is still stopped. */
function startingDaemon(written: number) {
  const far = tailHostPeer({ f1: written });
  const ferrets = [{ id: 'f1', state: 'running', harness: 'fake' }];
  let say: (state: HostState) => void = () => undefined;
  const tails = wireTails({
    kernel: {
      clock: fixedClock(),
      hosted: {
        peer: () => far.peer as never,
        onState: (_kind, listener) => {
          say = listener;
          listener('stopped');
          return () => undefined;
        },
      },
      lifecycle: { onStop: () => undefined } as unknown as TailsDeps['kernel']['lifecycle'],
    },
    loaded: async () => undefined,
    registry: { list: () => ferrets as never, get: id => ferrets.find(ferret => ferret.id === id) as never },
    harnessOf: () => ({ transcriptStamp: async (ferret: string) => ({ file: `/h/${ferret}.jsonl` }) }),
  });
  const over = (object: string) => syncSocket(contributions(tails.port.tailView, tails.port.tailHost), object);
  return { over, host: (state: HostState) => say(state) };
}

describe('a conversation followed while the machine is still starting', () => {
  test('nothing is said until the first rows are in, then one page of them', async () => {
    const daemon = startingDaemon(3);
    const device = await daemon.over('conversation:f1').connect();
    device.subscribe({ epoch: 1, seq: 1 });
    daemon.host('starting');
    await turns();
    const early = [...device.wire.frames];
    daemon.host('up');
    await turns();

    expect(early).toEqual([]);
    expect(device.wire.of('sync-gone')).toEqual([]);
    expect(device.wire.rows()).toEqual(['r2', 'r3']);
  });

  test('a ferret with no tail is gone once the first tails are in, and every conversation is when the host is parked', async () => {
    const daemon = startingDaemon(3);
    const stopped = await daemon.over('conversation:f2').connect();
    stopped.subscribe();
    daemon.host('up');
    await turns();
    expect(stopped.wire.frames.map(frame => frame.t)).toEqual(['sync-gone']);

    const broken = startingDaemon(3);
    const device = await broken.over('conversation:f1').connect();
    device.subscribe();
    broken.host('parked');
    await turns();
    expect(device.wire.frames.map(frame => frame.t)).toEqual(['sync-gone']);
  });
});
