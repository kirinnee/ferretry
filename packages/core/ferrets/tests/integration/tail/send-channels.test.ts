/**
 * A tail send, end to end over a real bus: the ledger's attempt goes to the Tail host, the host announces it, the daemon's
 * listener puts it on a fake channel server or a fake pane, and the answer settles the attempt. Proofs come from the
 * transcript: a channel send by the wrapper's send id, a typed send by the Claude user-message uuid.
 */
import { describe, expect, test } from 'bun:test';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import { instantFromEpochMs } from '@ferretry/std';
import type { AttemptResult, ChannelKind, TailDelivery } from '../../../contract/index.ts';
import { SettledEventSchema, settledOf } from '../../../contract/index.ts';
import { DELIVER_DEADLINE_MS } from '../../../tail/lib/channels.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailDeliveryListener } from '../../../tail/lib/delivery.ts';
import { line, nextId, settle, tailRig } from '../../unit/tail/support.ts';

const FILE = '/h/oak.jsonl';
const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1) await settle();
};

/** The Claude channel server and the pane, as a daemon sees them: what each took, and what each says. */
function daemonSide(options: { channel: 'listening' | 'silent'; pane: 'types' | 'busy' | 'unproven' }) {
  const pushed: string[] = [];
  const typed: string[] = [];
  const delivery: TailDelivery = {
    deliver: async (request): Promise<AttemptResult> => {
      if (request.channel === 'mcp-channel') {
        if (options.channel === 'silent') return { result: 'refused', reason: "the ferret's channel is not listening" };
        pushed.push(request.sendId);
        return { result: 'acked' };
      }
      if (options.pane === 'busy') return { result: 'refused', reason: 'the agent is still working on its turn' };
      if (options.pane === 'unproven') return { result: 'unknown', reason: 'typed, not proven' };
      typed.push(request.text);
      return { result: 'acked' };
    },
  };
  return { delivery, pushed, typed };
}

async function rigged(side: ReturnType<typeof daemonSide>) {
  const rig = tailRig({ channelsOf: () => ['mcp-channel', 'typed'] });
  rig.host.start();
  const conn = await rig.connect();
  const listener = createTailDeliveryListener({ newId: nextId });
  listener.register(side.delivery);
  listener.onState('up', () => conn.peer);
  await conn.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
  return { rig, conn, peer: conn.peer as BusPeer<TailsApi>, listener };
}

/** What the Mailbox's ledger does with the channels: one attempt at a time, the next only after a REFUSAL. */
async function ledger(rig: Awaited<ReturnType<typeof rigged>>, sendId: string, order: readonly ChannelKind[]) {
  const seen: { channel: ChannelKind; result: AttemptResult['result'] }[] = [];
  let n = 0;
  for (const channel of order) {
    n += 1;
    const before = rig.rig.settled.length;
    const handed = await rig.peer.call(nextId(), 'tails.send', {
      ferretId: 'oak',
      sendId,
      attempt: { n, channel, phase: 'handed', at: instantFromEpochMs(1_000) },
      text: 'hello oak',
    });
    expect(handed).toEqual({ ok: true, value: null });
    await catchUp();
    const settled = rig.rig.settled.slice(before).at(-1);
    if (settled === undefined) throw new Error('no answer');
    seen.push({ channel, result: settled.result.result });
    if (settled.result.result !== 'refused') break;
  }
  return seen;
}

describe('a tail send through the Claude channel and the pane', () => {
  test('an unknown key survives the channel, tails.settled and the Mailbox contract parser for its later proof', async () => {
    const side = daemonSide({ channel: 'listening', pane: 'types' });
    side.delivery.deliver = async () => ({ result: 'unknown', key: 'client-late', reason: 'invented lost answer' });
    const one = await rigged(side);
    expect(await ledger(one, 's-late', ['typed', 'mcp-channel'])).toEqual([{ channel: 'typed', result: 'unknown' }]);
    // This is the shared consumer parser, not a copy of the event shape.
    const parsed = settledOf(SettledEventSchema.parse(one.rig.settled.at(-1)));
    expect(parsed).toEqual({
      sendId: 's-late',
      n: 1,
      result: {
        result: 'unknown',
        key: 'client-late',
        reason: 'the channel could not confirm the send',
      },
    });
    expect(one.rig.deliveries.map(event => event.channel)).toEqual(['typed']);
    one.rig.files.append(FILE, line('u-late', 'hello oak', undefined, 'client-late'));
    await catchUp();
    expect(one.rig.proofs).toEqual([{ ferretId: 'oak', key: 'client-late', recordId: 'u-late', via: 'transcript' }]);
  });

  test('a channel send reaches the channel server and is proved by the wrapper send id', async () => {
    const side = daemonSide({ channel: 'listening', pane: 'types' });
    const one = await rigged(side);
    expect(await ledger(one, 's-chan', ['mcp-channel', 'typed'])).toEqual([
      { channel: 'mcp-channel', result: 'acked' },
    ]);
    expect(side.pushed).toEqual(['s-chan']);
    expect(side.typed).toEqual([]);
    expect(one.rig.settled.at(-1)?.result).toEqual({ result: 'acked', key: 's-chan' });
    one.rig.files.append(FILE, line('u1', 'hello oak', undefined, 's-chan'));
    await catchUp();
    expect(one.rig.proofs).toEqual([{ ferretId: 'oak', key: 's-chan', recordId: 'u1', via: 'transcript' }]);
  });

  test('a refused channel falls to typing, and a typed send is proved by the Claude user-message uuid', async () => {
    const side = daemonSide({ channel: 'silent', pane: 'types' });
    const one = await rigged(side);
    expect(await ledger(one, 's-typed', ['mcp-channel', 'typed'])).toEqual([
      { channel: 'mcp-channel', result: 'refused' },
      { channel: 'typed', result: 'acked' },
    ]);
    expect(side.pushed).toEqual([]);
    expect(side.typed).toEqual(['hello oak']);
    expect(one.rig.settled.at(-1)?.result).toEqual({ result: 'acked' });
    one.rig.files.append(FILE, line('u2', 'hello oak', undefined, 'uuid-7'));
    await catchUp();
    expect(one.rig.proofs).toEqual([{ ferretId: 'oak', key: 'uuid-7', recordId: 'u2', via: 'transcript' }]);
  });

  test('a delivered or unknown attempt never falls to the next channel: only a refusal does', async () => {
    const unproven = daemonSide({ channel: 'silent', pane: 'unproven' });
    const one = await rigged(unproven);
    expect(await ledger(one, 's-1', ['typed', 'mcp-channel'])).toEqual([{ channel: 'typed', result: 'unknown' }]);
    expect(unproven.pushed).toEqual([]);
    const busy = daemonSide({ channel: 'listening', pane: 'busy' });
    const two = await rigged(busy);
    expect(await ledger(two, 's-2', ['typed', 'mcp-channel'])).toEqual([
      { channel: 'typed', result: 'refused' },
      { channel: 'mcp-channel', result: 'acked' },
    ]);
  });

  test('a send whose host is down is refused or answered closed, never lost: the caller always hears', async () => {
    const side = daemonSide({ channel: 'listening', pane: 'types' });
    const one = await rigged(side);
    const request = {
      ferretId: 'ghost',
      sendId: 's-3',
      attempt: { n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1_000) },
      text: 'hello',
    } as const;
    const refused = await one.peer.call(nextId(), 'tails.send', request);
    expect(refused.ok).toBe(false);
    one.conn.daemonT.close();
    const closed = await one.peer.call(nextId(), 'tails.send', { ...request, ferretId: 'oak' });
    expect(closed.ok).toBe(false);
    expect(side.typed).toEqual([]);
    expect(side.pushed).toEqual([]);
  });

  test('an announce that is lost settles exactly one unknown after the deadline, and no second channel is tried', async () => {
    const side = daemonSide({ channel: 'listening', pane: 'types' });
    const one = await rigged(side);
    // The daemon is not listening on the link: the event goes nowhere, as a dropped announce does.
    one.listener.onState('down' as never, () => one.conn.peer);
    const handed = await one.peer.call(nextId(), 'tails.send', {
      ferretId: 'oak',
      sendId: 's-lost',
      attempt: { n: 1, channel: 'mcp-channel', phase: 'handed', at: instantFromEpochMs(1_000) },
      text: 'hello oak',
    });
    expect(handed).toEqual({ ok: true, value: null });
    await catchUp();
    expect(one.rig.settled).toEqual([]);
    await one.rig.time.advance(DELIVER_DEADLINE_MS);
    await catchUp();
    expect(one.rig.settled).toHaveLength(1);
    expect(one.rig.settled[0]?.result.result).toBe('unknown');
    // Unknown never falls to the next channel: nothing else was announced, pushed or typed.
    expect(one.rig.deliveries.map(event => event.channel)).toEqual(['mcp-channel']);
    expect(side.pushed).toEqual([]);
    expect(side.typed).toEqual([]);
  });
});
