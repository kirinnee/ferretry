import { expect, test } from 'bun:test';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { MACHINE_HELD } from '../../daemon/lib/fix-ladder.ts';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { nudgeStatusOf, runLadderNudge, settleNudges } from '../../daemon/lib/fix-ladder-nudge.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from '../../daemon/lib/state.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import type { NudgeDelivery } from '../../contract/ladder-state.ts';
import { WardenStateFileSchema } from '../../contract/wire.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
type SendRecord = NonNullable<Awaited<ReturnType<ConversationApi['sendRecord']>>>;
function world() {
  const w = {
    state: {} as WardenRuntimeState,
    now: NOW,
    launch: 'L1' as string | undefined,
    calls: [] as string[],
    gates: 0,
    refuseAt: 0,
    /** What the refused gate call says: any sentence is a refusal about the ferret; the machine's own hold is not. */
    refuseWith: 'held' as string,
    throwGate: false,
    send: 'delivered' as 'delivered' | 'queued' | 'throw' | 'string' | 'missing',
    status: 'unknown' as NudgeDelivery,
    proof: undefined as string | undefined,
    readThrows: false,
    lead: 'lead' as 'lead' | 'unsent' | 'throw',
    told: [] as string[],
    writes: 0,
    writeFail: 0,
  };
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => w.now,
    remedies: {
      interrupt: async () => ({ pressed: true }),
      stop: async () => {},
      nudgeReceipt: async (_id, _message, key) => {
        w.calls.push(key ?? 'no key');
        if (w.send === 'throw') throw Error('lost');
        if (w.send === 'string') throw 'lost';
        return {
          delivered: w.send === 'delivered',
          sendId: key,
          state: w.send === 'delivered' ? 'delivered' : 'pending',
        };
      },
      nudgeStatus: async () => {
        if (w.readThrows) throw Error('read');
        return { state: w.status, ...(w.proof === undefined ? {} : { provenAt: w.proof }) };
      },
    },
    present: async () => true,
    stop: async () => {
      throw Error('unexpected stop');
    },
    startCheck: async () => {
      throw Error('unexpected start check');
    },
    stopped: async () => ({ state: 'unknown' }),
    start: async () => {
      throw Error('unexpected start');
    },
    gate: async () => {
      w.gates++;
      if (w.throwGate) throw Error('read');
      return w.gates === w.refuseAt ? w.refuseWith : undefined;
    },
    launch: async () => w.launch,

    lead: async r => {
      w.told.push(r.causeKey);
      if (w.lead === 'throw') throw Error('lead');
      return w.lead;
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
  };
  const write = async (state: WardenRuntimeState) => {
    w.writes++;
    if (w.writes === w.writeFail) throw Error('disk');
    w.state = state;
  };
  const run = async (id = 'f', cause?: 'loop') => {
    if (w.send === 'missing') delete ports.remedies.nudgeReceipt;
    const pass = await runLadderNudge(ports, id, w.state, write, undefined, cause);
    w.state = pass.state;
    return pass;
  };
  const settle = async () => {
    w.state = await settleNudges(ports, w.state, write);
  };
  return { w, ports, write, run, settle };
}
test.each(['delivered', 'queued', 'throw', 'string', 'missing'] as const)(
  'a %s attempt has one stable id and never retypes without proof of non-delivery',
  async kind => {
    const { w, run, settle } = world();
    w.send = kind;
    await run();
    const first = w.state.recoveryNotes!.f!;
    w.state = parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state)));
    w.now += 300000;
    await settle();
    await run();
    expect(w.state.recoveryNotes!.f!.tries).toBe(1);
    expect(w.state.recoveryNotes!.f!.sendId).toBe(first.sendId);
    expect(w.calls).toHaveLength(kind === 'missing' ? 0 : 1);
    expect(w.told).toEqual([]);
  },
);
test('only proven non-delivery earns a different second id, after the full wait; a quiet episode then proceeds', async () => {
  const { w, run, settle } = world();
  w.send = 'queued';
  await run();
  w.status = 'not-delivered';
  await settle();
  expect(w.calls).toHaveLength(1);
  w.now += 10000;
  await settle();
  expect(w.calls).toHaveLength(2);
  expect(w.calls[0]).not.toBe(w.calls[1]);
  w.now += 20000;
  await settle();
  await run();
  expect(w.calls).toHaveLength(2);
  expect(w.told).toEqual([]);
});
test('later delivery is read from the same send, and its transcript proof is retained through an unreadable status', async () => {
  const { w, run, settle } = world();
  w.send = 'queued';
  await run();
  w.status = 'delivered';
  w.proof = new Date(NOW).toISOString();
  await settle();
  expect(w.state.recoveryNotes!.f).toMatchObject({ delivery: 'delivered', provenAt: w.proof });
  w.readThrows = true;
  w.now += 10000;
  await settle();
  expect(w.state.recoveryNotes!.f!.delivery).toBe('delivered');
  expect(w.calls).toHaveLength(1);
  w.readThrows = false;
  w.status = 'not-delivered';
  await settle();
  expect(w.state.recoveryNotes!.f!.delivery).toBe('delivered');
  expect(w.calls).toHaveLength(1);
});
test.each(['unsent', 'throw'] as const)(
  'an unproven loop note leaves its lead word owing through %s until accepted',
  async kind => {
    const { w, run, settle } = world();
    w.send = 'throw';
    await run('f', 'loop');
    w.now += 10000;
    w.lead = kind;
    await settle();
    expect(w.state.recoveryNotes!.f).toMatchObject({ leadOwed: true });
    expect(w.state.recoveryNotes!.f!.told).toBeUndefined();
    w.state = { ...w.state, recoveryNotes: { f: { ...w.state.recoveryNotes!.f!, closed: true } } };
    w.lead = 'lead';
    await settle();
    await settle();
    expect(w.state.recoveryNotes!.f!.told).toBe(true);
    expect(w.told).toHaveLength(2);
    expect(w.told[0]).toBe(w.told[1]);
    expect(w.calls).toHaveLength(1);
  },
);
test('a proven loop note never creates the missing-proof report', async () => {
  const { w, run, settle } = world();
  await run('f', 'loop');
  w.status = 'delivered';
  w.proof = new Date(NOW).toISOString();
  w.now += 10000;
  await settle();
  expect(w.told).toEqual([]);
  expect(w.state.recoveryNotes!.f!.provenAt).toBe(w.proof);
});
test.each(['unknown', 'episode', 'early', 'early-throw', 'late', 'late-throw'] as const)(
  '%s refuses before typing; a proven no-call can be retried under the same planned id',
  async kind => {
    const { w, ports, run, settle } = world();
    await run('probe');
    expect(w.calls).toHaveLength(1);
    w.calls = [];
    w.gates = 0;
    if (kind === 'unknown') w.launch = undefined;
    if (kind === 'episode')
      w.state = {
        recoveryEpisodes: {
          f: { episode: new Date(NOW).toISOString(), at: new Date(NOW).toISOString(), launch: 'L1', phase: 'pressed' },
        },
      };
    if (kind === 'early') w.refuseAt = 1;
    if (kind === 'early-throw') w.throwGate = true;
    if (kind === 'late') w.refuseAt = 2;
    if (kind === 'late-throw')
      ports.gate = async () => {
        if (++w.gates === 2) throw Error('read');
        return undefined;
      };
    await run();
    expect(w.calls).toEqual([]);
    if (kind.startsWith('early') || kind.startsWith('late')) {
      const id = w.state.recoveryNotes!.f!.sendId;
      w.now += 10000;
      ports.gate = async () => undefined;
      await settle();
      expect(w.calls).toEqual([id]);
      expect(w.state.recoveryNotes!.f!.tries).toBe(1);
    }
  },
);
test('a failed intent write types nothing, and a crash after send never replays that send', async () => {
  const { w, run } = world();
  w.writeFail = 1;
  await expect(run()).rejects.toThrow('disk');
  expect(w.calls).toEqual([]);
  w.writeFail = 3;
  await run();
  const id = w.calls[0];
  w.now += 10000;
  await run();
  expect(w.calls).toEqual([id!]);
});
test('ferrets and external launches have separate nudge episodes', async () => {
  const { w, run } = world();
  await run();
  await run('other');
  w.launch = 'L2';
  w.now += 10000;
  await run();
  expect(w.calls).toHaveLength(3);
  expect(w.state.recoveryNotes!.f!.launch).toBe('L2');
  expect(w.state.recoveryNotes!.other!.launch).toBe('L1');
});
test('a throwing launch lookup cannot send or spend a nudge', async () => {
  const { w, ports, run } = world();
  await run('probe');
  expect(w.calls).toHaveLength(1);
  ports.launch = async () => {
    throw Error('read');
  };
  await run();
  expect(w.calls).toHaveLength(1);
  expect(w.state.recoveryNotes!.f).toBeUndefined();
});
test('closed, told, or owed nudge episodes cannot type another line', async () => {
  for (const flag of ['closed', 'told', 'leadOwed'] as const) {
    const { w, run } = world();
    await run();
    w.state = { recoveryNotes: { f: { ...w.state.recoveryNotes!.f!, [flag]: true } } };
    w.now += 10000;
    await run();
    expect(w.calls).toHaveLength(1);
  }
});
test('malformed critical recovery state fails closed in both readers', () => {
  for (const section of [
    { recoveryEpisodes: { f: { at: 'bad', phase: 'pressed' } } },
    { recoveryRestarts: { f: 17 } },
    { recoveryNotes: { f: { tries: -1 } } },
    { recoveryDelays: { f: { count: 0, lastAtMs: 0 } } },
  ]) {
    expect(WardenStateFileSchema.safeParse({ format: 1, ...section }).success).toBe(false);
    expect(() => parseWardenRuntimeState(section)).toThrow('recovery section');
  }
});
test.each([
  [undefined, 'unknown'],
  [{ fate: 'accepted' }, 'pending'],
  [{ fate: 'queued' }, 'pending'],
  [{ fate: 'unaccounted' }, 'unknown'],
  [{ fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: true }, 'not-delivered'],
  [{ fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: false }, 'unknown'],
  [{ fate: 'cancelled', cancelEffect: 'cleared' }, 'not-delivered'],
  [{ fate: 'cancelled', cancelEffect: 'left_in_composer' }, 'unknown'],
  [{ fate: 'cancelled', cancelEffect: 'left_in_queue' }, 'unknown'],
  [{ fate: 'delivered' }, 'delivered'],
] as const)('Mailbox status %j maps conservatively to %s', (record, expected) => {
  expect(nudgeStatusOf(record as SendRecord | undefined, NOW).state).toBe(expected);
});
test.each(['valid', 'missing', 'future', 'before-accept', 'invalid'] as const)(
  'a %s transcript observation is checked against acceptance and now',
  kind => {
    const observed = kind === 'valid' ? NOW : kind === 'future' ? NOW + 1 : kind === 'before-accept' ? NOW - 2000 : NaN;
    const row = {
      fate: 'delivered',
      acceptedAt: new Date(NOW - 1000).toISOString(),
      ...(kind === 'missing'
        ? {}
        : { evidence: { observedAt: Number.isFinite(observed) ? new Date(observed).toISOString() : 'bad' } }),
    } as SendRecord;
    expect(nudgeStatusOf(row, NOW).provenAt).toBe(kind === 'valid' ? new Date(NOW).toISOString() : undefined);
  },
);

test('a closed loop note without a debt is not read, retried, or newly reported', async () => {
  const { w, run, settle } = world();
  await run('f', 'loop');
  expect(w.calls).toHaveLength(1);
  w.state = { ...w.state, recoveryNotes: { f: { ...w.state.recoveryNotes!.f!, closed: true } } };
  w.now += 10000;
  await settle();
  expect(w.calls).toHaveLength(1);
  expect(w.told).toEqual([]);
});

test('proven non-delivery survives a later unreadable status and alone permits the second attempt after its wait', async () => {
  const { w, run, settle } = world();
  w.send = 'queued';
  await run();
  w.status = 'not-delivered';
  await settle();
  w.status = 'unknown';
  await settle();
  expect(w.state.recoveryNotes?.f?.delivery).toBe('not-delivered');
  expect(w.calls).toHaveLength(1);
  w.now += 10000;
  await settle();
  expect(w.calls).toHaveLength(2);
  expect(w.calls[1]).not.toBe(w.calls[0]);
  expect(w.state.recoveryNotes?.f?.tries).toBe(2);
});

const pickupOf = (confirm: () => Promise<boolean>, sendId = 'pickup-1') => ({ sendId, endedAt: NOW - 60_000, confirm });

test('pickup runs the ordinary ladder nudge with its stable id, and its confirmation LAST, right before the submit', async () => {
  const { w, ports, write } = world();
  const order: string[] = [];
  const proofs: unknown[] = [];
  ports.gate = async (_id, _act, proof) => {
    order.push('gate');
    proofs.push(proof?.pickup);
    return undefined;
  };
  const sent = ports.remedies.nudgeReceipt!;
  ports.remedies.nudgeReceipt = async (...args) => {
    order.push('submit');
    return await sent(...args);
  };
  const plain = async (state: WardenRuntimeState) => {
    order.push(state.recoveryNotes?.f?.phase === 'intended' ? 'intent' : 'write');
    await write(state);
  };
  const pass = await new WardenStuckLadder(ports).nudge(
    'f',
    w.state,
    plain,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => {
      order.push('confirm');
      return true;
    }),
  );
  expect(order.filter(step => step !== 'write')).toEqual(['gate', 'intent', 'gate', 'confirm', 'submit']);
  expect(proofs).toEqual([
    { sendId: 'pickup-1', endedAt: NOW - 60_000 },
    { sendId: 'pickup-1', endedAt: NOW - 60_000 },
  ]);
  expect(w.calls).toEqual(['pickup-1']);
  expect(pass.receipt).toMatchObject({ sendId: 'pickup-1', delivered: true });
  expect(pass.act?.outcome).toBe('done');
});

test.each([
  ['declines', async () => false],
  ['cannot be read', async () => Promise.reject(new Error('read'))],
])(
  'r3 #1: a pickup whose confirmation %s sends nothing, and the intent is settled as not sent',
  async (_why, confirm) => {
    const { w, ports, write } = world();
    const pass = await new WardenStuckLadder(ports).nudge(
      'f',
      w.state,
      write,
      'continue',
      undefined,
      'L1',
      pickupOf(confirm),
    );
    expect(w.calls).toEqual([]);
    expect(pass.receipt).toBeUndefined();
    expect(pass.state.recoveryNotes?.f).toBeUndefined();
    expect(w.state.recoveryNotes?.f).toBeUndefined();
    expect(w.state.recoveryDelays?.f).toBeUndefined();
  },
);

test.each([1, 2])('a pickup refused by gate %i sends nothing and leaves no row or delay', async gate => {
  const { w, ports, write } = world();
  w.refuseAt = gate;
  let confirmed = 0;
  const ladder = new WardenStuckLadder(ports);
  const refused = await ladder.nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => (++confirmed, true)),
  );
  expect(refused.receipt).toBeUndefined();
  expect(w.calls).toEqual([]);
  expect(confirmed).toBe(0);
  expect(w.state.recoveryNotes?.f).toBeUndefined();
  expect(w.state.recoveryDelays?.f).toBeUndefined();
  // The same stable id is simply used again later.
  w.refuseAt = 0;
  const pass = await ladder.nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => true),
  );
  expect(w.calls).toEqual(['pickup-1']);
  expect(pass.receipt?.sendId).toBe('pickup-1');
});

test('a pickup leaves the ferret ordinary recovery row exactly as it found it', async () => {
  const { w, ports, write, run } = world();
  w.send = 'queued';
  await run();
  const ordinary = w.state.recoveryNotes!.f!;
  const pass = await new WardenStuckLadder(ports).nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => true),
  );
  expect(pass.receipt?.sendId).toBe('pickup-1');
  expect(w.state.recoveryNotes!.f).toEqual(ordinary);
});

test('a pickup refused at the call because the internet went is nothing sent: no act, no row, and the same id may be tried again', async () => {
  const { w, ports, write } = world();
  const online = ports.remedies.nudgeReceipt;
  ports.remedies.nudgeReceipt = async () => {
    throw new OfflineRefusedError();
  };
  const once = async () =>
    await new WardenStuckLadder(ports).nudge(
      'f',
      w.state,
      write,
      'continue',
      undefined,
      'L1',
      pickupOf(async () => true),
    );
  const before = structuredClone(w.state);
  const refused = await once();
  expect(refused.act).toBeUndefined();
  expect(refused.receipt).toBeUndefined();
  expect(w.state.recoveryNotes?.f).toBeUndefined();
  expect(w.state.recoveryDelays ?? {}).toEqual(before.recoveryDelays ?? {});
  ports.remedies.nudgeReceipt = online;
  expect((await once()).receipt?.delivered).toBe(true);
  expect(w.calls).toEqual(['pickup-1']);
});

test('an unknown pickup send keeps its stable id and is settled, never retyped under another', async () => {
  const { w, ports, write } = world();
  w.send = 'throw';
  const pass = await new WardenStuckLadder(ports).nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => true),
  );
  expect(pass.receipt).toEqual({ delivered: false, sendId: 'pickup-1', state: 'unknown' });
  expect(pass.act?.outcome).toBe('failed');
  expect(w.calls).toEqual(['pickup-1']);
  expect(w.state.recoveryNotes?.f).toBeUndefined();
});

test('a pickup with no delivery port reports an unknown send, and one with no launch does nothing', async () => {
  const { w, ports, write } = world();
  w.send = 'missing';
  delete ports.remedies.nudgeReceipt;
  const ladder = new WardenStuckLadder(ports);
  const pass = await ladder.nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => true),
  );
  expect(pass.act?.outcome).toBe('failed');
  w.launch = undefined;
  const none = await new WardenStuckLadder(ports).nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    undefined,
    pickupOf(async () => true),
  );
  expect(none.receipt).toBeUndefined();
  expect(w.calls).toEqual([]);
});

test('a failed settling write after the send does not lose the receipt', async () => {
  const { w, ports } = world();
  let writes = 0;
  const flaky = async (state: WardenRuntimeState) => {
    if (++writes >= 3) throw new Error('disk');
    w.state = state;
  };
  const pass = await runLadderNudge(
    ports,
    'f',
    w.state,
    flaky,
    undefined,
    undefined,
    pickupOf(async () => true),
  );
  expect(pass.receipt?.sendId).toBe('pickup-1');
});

test('r3 E: a pickup does not weaken later ordinary recovery of the next working turn on the same launch', async () => {
  const { w, ports, write, run } = world();
  await new WardenStuckLadder(ports).nudge(
    'f',
    w.state,
    write,
    'continue',
    undefined,
    'L1',
    pickupOf(async () => true),
  );
  w.now += 60_000;
  // The same ferret freezes again in its next working turn, on the same launch: the ordinary ladder nudges it.
  await run();
  expect(w.calls).toHaveLength(2);
  expect(w.calls[0]).toBe('pickup-1');
  expect(w.calls[1]).toStartWith('warden-nudge:f:L1:');
  expect(w.state.recoveryNotes?.f).toMatchObject({ launch: 'L1', tries: 1 });
});
test.each([false, true])(
  'the machine holding the nudge at its second final check gives the spent delay back and sends nothing (an earlier delay: %s)',
  async earlier => {
    // Arrange: the first check passes, the second finds the machine holding it; an earlier try's delay may already have run out
    const { w, run } = world();
    const before = { count: 1, lastAtMs: NOW - 60_000 };
    if (earlier) w.state = { recoveryDelays: { f: before } } as WardenRuntimeState;
    w.refuseAt = 2;
    w.refuseWith = MACHINE_HELD.overloaded;

    // Act
    await run();

    // Assert: nothing was typed, no try was counted, the delay is as it was before this pass, and the planned nudge stands unsent
    expect(w.calls).toEqual([]);
    expect(w.state.recoveryDelays?.f).toEqual(earlier ? before : undefined);
    expect(w.state.recoveryNotes?.f).toMatchObject({ tries: 0, delivery: 'not-delivered' });

    // Act: the machine lets it go at the next look
    await run();

    // Assert: the line is typed once, as the first try
    expect(w.calls).toHaveLength(1);
    expect(w.state.recoveryNotes?.f?.tries).toBe(1);
  },
);
