import { expect, test } from 'bun:test';
import { MINTED_ECHO_MASK, secretMask, type SecretName } from '@ferretry/core-vault/contract';
import {
  CommandOverrules,
  type CommandRefusals,
  type CommandOverrulePorts,
} from '../../daemon/lib/command-overrules.ts';

/** A prompt observed now: its launch count is read with it, as the prompt handler does. */
const remember = (service: CommandOverrules, ferret: string, launch: string, text: string, masked = false) =>
  service.remember(ferret, launch, text, masked, service.generation(ferret));

const DAY = 86_400_000;
function fixture() {
  let now = 1_800_000_000_000;
  let mono = 0;
  let rows: CommandRefusals = {};
  let launch: string | undefined = 'launch-1';
  let number = 0;
  const notes: string[] = [];
  const writes: CommandRefusals[] = [];
  const ports: CommandOverrulePorts = {
    store: {
      read: async () => structuredClone(rows),
      write: async value => {
        rows = structuredClone(value);
        writes.push(rows);
      },
    },
    nowMs: () => now,
    monotonicMs: () => mono,
    id: () => `refusal-${++number}`,
    launch: async () => launch,
    digest: async command => `digest:${command}`,
    mask: async command => command.replaceAll('PRIVATE', '[masked]'),
    tell: async (_ferret, note) => {
      notes.push(note);
      return true;
    },
  };
  const service = new CommandOverrules(ports);
  return {
    ports,
    service,
    notes,
    writes,
    advance: (ms: number) => {
      now += ms;
      mono += ms;
    },
    clock: (value: number) => {
      now = value;
    },
    monotonic: (value: number) => {
      mono = value;
    },
    launch: (value?: string) => {
      launch = value;
    },
    rows: () => rows,
    seed: (value: CommandRefusals) => {
      rows = value;
    },
    remember: () => remember(service, 'ferret-1', 'launch-1', 'git push origin'),
  };
}

test('a refusal retains only its digest and masked display text and exposes neither digest nor launch', async () => {
  const f = fixture();
  const id = await f.remember();
  expect(id).toBe('refusal-1');
  expect(f.rows()[id!]!.masked).toBe('git push origin');
  const shown = await f.service.list();
  expect(shown).toEqual([
    { id: id!, ferret: 'ferret-1', command: 'git push origin', at: 1_800_000_000_000, state: 'refused' },
  ]);
  expect(JSON.stringify(shown)).not.toContain('digest:');
});

test('allowing a refusal saves one permission before the masked ordinary-mailbox note', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.ports.tell = async (ferret, text) => {
    expect(f.rows()[id]!.state).toBe('allowed');
    expect(ferret).toBe('ferret-1');
    expect(text).toContain('Run exactly this again, once.');
    expect(text).not.toContain('SECRET');
    return true;
  };
  await f.service.allow(id);
  expect((await f.service.list())[0]?.state).toBe('allowed');
  expect((await f.service.list())[0]?.until).toBe(1_800_000_900_000);
  f.advance(60_000);
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect((await f.service.list())[0]?.until).toBe(1_800_000_900_000);
});

test('only exact command bytes, ferret and launch match an allowed refusal', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  await f.service.allow(id);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  expect(await f.service.matching('ferret-2', 'launch-1', 'git push origin')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-2', 'git push origin')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git  push origin')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin ')).toBeUndefined();
});

test('an allowed Yes is durably spent exactly once before its caller may press', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  expect(
    await Promise.all([
      f.service.take(id, 'ferret-1', 'launch-1', 'git push origin'),
      f.service.take(id, 'ferret-1', 'launch-1', 'git push origin'),
    ]),
  ).toEqual([true, false]);
  expect(f.rows()[id]?.state).toBe('used');
  expect(await new CommandOverrules(f.ports).matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  expect((await f.service.list())[0]?.state).toBe('used');
});

for (const wrong of ['id', 'ferret', 'launch', 'bytes'] as const) {
  test(`a take with the wrong ${wrong} spends nothing`, async () => {
    const f = fixture();
    const id = (await f.remember())!;
    await f.service.allow(id);
    expect(
      await f.service.take(
        wrong === 'id' ? 'unknown' : id,
        wrong === 'ferret' ? 'other' : 'ferret-1',
        wrong === 'launch' ? 'other' : 'launch-1',
        wrong === 'bytes' ? 'git push ORIGIN' : 'git push origin',
      ),
    ).toBe(false);
    expect(f.rows()[id]?.state).toBe('allowed');
  });
}

test('a refusal may be allowed up to 24 hours, then the grant gets its own full 15 minutes', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.advance(DAY - 1);
  await f.service.allow(id);
  f.advance(899_999);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  f.advance(1);
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
  expect((await f.service.list())[0]?.state).toBe('expired');
});

test('an unallowed refusal expires at exactly 24 hours', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.advance(DAY);
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect((await f.service.list())[0]?.state).toBe('expired');
});

for (const next of [undefined, 'another-launch']) {
  test(`end or relaunch (${next}) revokes both refused and allowed rows`, async () => {
    const f = fixture();
    const first = (await f.remember())!;
    const second = (await f.remember())!;
    await f.service.allow(second);
    f.launch(next);
    await expect(f.service.allow(first)).rejects.toThrow('gone');
    expect(await f.service.take(second, 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
    expect((await f.service.list()).map(row => row.state)).toEqual(['expired', 'expired']);
  });
}

test('an old launch cannot create a new refusal receipt', async () => {
  const f = fixture();
  f.launch('other');
  expect(await f.remember()).toBeUndefined();
  expect(f.writes).toEqual([]);
});

test('unknown rows, duplicate ids and a broken clock never allow anything', async () => {
  const f = fixture();
  await expect(f.service.allow('unknown')).rejects.toThrow('gone');
  const id = (await f.remember())!;
  f.ports.id = () => 'refusal-1';
  await expect(f.remember()).rejects.toThrow('gone');
  f.monotonic(Number.NaN);
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect((await f.service.list())[0]?.state).toBe('expired');
});

test('an allowed row this run holds no grant for is never spent, and reads as expired', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const row = f.rows()[id]!;
  f.seed({ malformed: { ...row, state: 'allowed' } });
  expect(await f.service.take('malformed', 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
  expect((await f.service.list()).find(item => item.id === 'malformed')?.state).toBe('expired');
});

test('retention and the receipt bound refuse new receipts without granting or discarding live old ones', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const row = f.rows()[id]!;
  f.seed(Object.fromEntries(Array.from({ length: 1_024 }, (_, i) => [String(i), row])));
  expect(await f.remember()).toBeUndefined();
  expect(Object.keys(f.rows())).toHaveLength(1_024);
  f.advance(2 * DAY);
  expect(await f.remember()).toBe('refusal-3');
  expect(Object.keys(f.rows())).toEqual(['refusal-3']);
});

test('failed masking, reads, writes and hashing never give a caller a permission', async () => {
  for (const operation of ['mask', 'read', 'write', 'digest'] as const) {
    const f = fixture();
    const fail = async (): Promise<never> => {
      throw new Error('unavailable');
    };
    if (operation === 'read' || operation === 'write') f.ports.store[operation] = fail;
    else f.ports[operation] = fail;
    await expect(f.remember()).rejects.toThrow('unavailable');
    expect(f.notes).toEqual([]);
  }
});

test('a failed permission write emits no note and a failed spend write emits no Yes', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const save = f.ports.store.write;
  f.ports.store.write = async () => {
    throw new Error('unavailable');
  };
  await expect(f.service.allow(id)).rejects.toThrow('unavailable');
  expect(f.notes).toEqual([]);
  f.ports.store.write = save;
  await f.service.allow(id);
  f.ports.store.write = async () => {
    throw new Error('unavailable');
  };
  await expect(f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).rejects.toThrow('unavailable');
});

test('a command whose text was masked is kept hidden, shown masked, and can never be allowed', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push PRIVATE'))!;
  expect(f.rows()[id]!.state).toBe('masked');
  expect((await f.service.list())[0]).toMatchObject({ command: 'git push [masked]', state: 'masked' });
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect(f.notes).toEqual([]);
});

test('a refusal or grant from before a daemon restart is shown but never allowable', async () => {
  const f = fixture();
  const open = (await f.remember())!;
  const granted = (await f.remember())!;
  await f.service.allow(granted);
  const restarted = new CommandOverrules(f.ports);
  expect((await restarted.list()).map(row => row.state)).toEqual(['expired', 'expired']);
  await expect(restarted.allow(open)).rejects.toThrow('gone');
  await expect(restarted.allow(granted)).rejects.toThrow('gone');
  expect(await restarted.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  expect(await restarted.take(granted, 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
});

test('the 15 minutes of a grant run on the monotonic clock, whatever the wall clock does', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  f.clock(1_700_000_000_000);
  f.advance(16 * 60_000);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  expect((await f.service.list())[0]?.state).toBe('expired');
});

test('the 24 hours to allow also run on the monotonic clock', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.monotonic(DAY);
  await expect(f.service.allow(id)).rejects.toThrow('gone');
});

test('a grant whose deadline passes while its spend is written is spent but never pressed', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  const save = f.ports.store.write;
  f.ports.store.write = async rows => {
    await save(rows);
    f.advance(16 * 60_000);
  };
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
  expect(f.rows()[id]?.state).toBe('used');
});

test('the Mailbox outcome is reported once: a note that failed keeps the grant to its end, and there is no second grant or resend', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const sends: string[] = [];
  f.ports.tell = async (_ferret, text, refusal) => {
    sends.push(refusal);
    // An absolute expiry, only for this run, and a restart means ask again.
    if (!text.includes('before 2027-01-') || !text.includes('only for this run of you') || !text.includes('ask again'))
      throw new Error('note');
    return false;
  };
  const answer = await f.service.allow(id);
  expect(answer).toEqual({ told: false, until: 1_800_000_900_000, standing: 'allowed' });
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect(sends).toEqual([id]);
});

test('a spent allowance is marked pressed only once the Yes was typed', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  await f.service.pressed(id);
  expect(f.rows()[id]!.state).toBe('allowed');
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(true);
  await f.service.pressed(id);
  expect(f.rows()[id]!.state).toBe('pressed');
});

test('a launch announced for a ferret ends its open refusals and grants at once, and nothing else', async () => {
  const f = fixture();
  const open = (await f.remember())!;
  const granted = (await f.remember())!;
  await f.service.allow(granted);
  const other = (await remember(f.service, 'ferret-2', 'launch-1', 'ls'))!;
  const writes = f.writes.length;
  f.service.dropFerret('ferret-1');
  expect(f.writes.length).toBe(writes);
  await expect(f.service.allow(open)).rejects.toThrow('gone');
  expect(await f.service.take(granted, 'ferret-1', 'launch-1', 'git push origin')).toBe(false);
  expect((await f.service.list()).map(row => [row.id, row.state])).toEqual([
    [open, 'expired'],
    [granted, 'expired'],
    [other, 'refused'],
  ]);
});

test('a launch announced while the grant is being written leaves nothing granted', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const save = f.ports.store.write;
  f.ports.store.write = async rows => {
    await save(rows);
    f.service.dropFerret('ferret-1');
  };
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
});

for (const text of ['echo [redacted]', 'echo [redacted:TOKEN]', 'echo abc…[cut]', 'echo [secret:TOKEN]'])
  test(`a command holding the mask marker ${JSON.stringify(text)} is hidden and never offered, whatever the masker said`, async () => {
    const f = fixture();
    const id = (await remember(f.service, 'ferret-1', 'launch-1', text))!;
    expect(f.rows()[id]!.state).toBe('masked');
    await expect(f.service.allow(id)).rejects.toThrow('gone');
  });

test('a refusal whose pane held a marker is hidden too', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'ls', true))!;
  expect(f.rows()[id]!.state).toBe('masked');
});

test('receipts are bounded in bytes as well as in rows', async () => {
  const f = fixture();
  expect(await remember(f.service, 'ferret-1', 'launch-1', 'x'.repeat(600 * 1024))).toBeUndefined();
  expect(f.rows()).toEqual({});
});

test('a Mailbox that throws is told:false, never a thrown error and never a second grant', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.ports.tell = async () => {
    throw new Error('queue down');
  };
  expect(await f.service.allow(id)).toMatchObject({ told: false });
  expect((await f.service.list())[0]?.state).toBe('allowed');
});

test('a launch announced while the refusal is being written leaves it shown and never allowable', async () => {
  const f = fixture();
  const save = f.ports.store.write;
  let dropped = false;
  f.ports.store.write = async rows => {
    await save(rows);
    if (!dropped) f.service.dropFerret('ferret-1');
    dropped = true;
  };
  const id = (await f.remember())!;
  expect(f.rows()[id]!.state).toBe('refused');
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect((await f.service.list())[0]?.state).toBe('expired');
});

test('every marker the Vault writes, from its own constants, hides a command', async () => {
  const f = fixture();
  for (const text of [`echo ${secretMask('TOKEN' as SecretName)}`, `echo ${MINTED_ECHO_MASK}`, 'echo abc…[cut]']) {
    const id = (await remember(f.service, 'ferret-1', 'launch-1', text))!;
    expect(f.rows()[id]!.state).toBe('masked');
  }
});

test('the secure-copy and every Vault marker hide a command and its pane', async () => {
  const f = fixture();
  for (const text of [
    'echo [sealed:copy1]',
    'echo [hidden: part of a value typed here is on this line]',
    'echo [redacted:input !A7]',
  ]) {
    const id = (await remember(f.service, 'ferret-1', 'launch-1', text))!;
    expect(f.rows()[id]!.state).toBe('masked');
  }
});

test('the in-memory maps are pruned with the stored rows, and stay under the cap through repeated retention cycles', async () => {
  const f = fixture();
  const open = () => {
    const held = f.service as unknown as { eligible: Map<string, unknown>; grants: Map<string, unknown> };
    return held.eligible.size + held.grants.size;
  };
  for (let cycle = 0; cycle < 6; cycle++) {
    const id = (await f.remember())!;
    if (cycle % 2 === 0) await f.service.allow(id);
    f.advance(3 * DAY);
    await f.remember();
    expect(open()).toBeLessThanOrEqual(2);
  }
  expect(Object.keys(f.rows()).length).toBeLessThanOrEqual(2);
});

test('a relaunch announced BEFORE the queued remember starts drops the refusal, and so does one during any step', async () => {
  const f = fixture();
  const observed = f.service.generation('ferret-1');
  f.service.dropFerret('ferret-1');
  expect(await f.service.remember('ferret-1', 'launch-1', 'git push origin', false, observed)).toBeUndefined();
  expect(f.writes).toEqual([]);
  for (const step of ['launch', 'digest', 'mask', 'read'] as const) {
    const g = fixture();
    const seen = g.service.generation('ferret-1');
    const drop = () => g.service.dropFerret('ferret-1');
    if (step === 'launch') g.ports.launch = async () => (drop(), 'launch-1');
    if (step === 'digest') g.ports.digest = async command => (drop(), `digest:${command}`);
    if (step === 'mask') g.ports.mask = async command => (drop(), command);
    if (step === 'read') g.ports.store.read = async () => (drop(), {});
    expect(await g.service.remember('ferret-1', 'launch-1', 'git push origin', false, seen)).toBeUndefined();
    expect(g.writes).toEqual([]);
  }
});

test('incarnation ids only go up; a forgotten ferret takes none back, and an observation of it can never insert', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  const first = f.service.generation('ferret-1');
  f.service.dropFerret('ferret-1');
  const second = f.service.generation('ferret-1');
  expect(second).toBeGreaterThan(first);
  f.service.forget('ferret-1');
  expect((await f.service.list())[0]?.state).toBe('expired');
  // Nothing is kept for a ferret that left the roster.
  expect((f.service as unknown as { launches: Map<string, number> }).launches.has('ferret-1')).toBe(false);
  // An observation made before it left finds no entry, so it matches nothing: no default, no zero.
  expect(await f.service.remember('ferret-1', 'launch-1', 'git push origin', false, second)).toBeUndefined();
  expect(await f.service.remember('ferret-1', 'launch-1', 'git push origin', false, 0)).toBeUndefined();
  // A ferret restored later is a new incarnation with a new id, whatever it was before.
  const restored = f.service.generation('ferret-1');
  expect(restored).toBeGreaterThan(second);
  expect(f.service.generation('ferret-2')).toBeGreaterThan(restored);
});

test('a launch announced while the Mailbox settles takes the grant, and the answer says so', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.ports.tell = async () => {
    f.service.dropFerret('ferret-1');
    return true;
  };
  expect(await f.service.allow(id)).toMatchObject({ told: true, standing: 'relaunched' });
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
});

test('one read after the Mailbox settles: stopped, expired, relaunched or still allowed, as the list reads it', async () => {
  for (const [label, during, standing, listed] of [
    ['still allowed', () => undefined, 'allowed', 'allowed'],
    ['stopped', (f: ReturnType<typeof fixture>) => f.launch(undefined), 'stopped', 'expired'],
    ['expired', (f: ReturnType<typeof fixture>) => f.advance(16 * 60_000), 'expired', 'expired'],
    ['relaunched', (f: ReturnType<typeof fixture>) => f.launch('launch-2'), 'relaunched', 'expired'],
  ] as const) {
    const f = fixture();
    const id = (await f.remember())!;
    f.ports.tell = async () => {
      during(f);
      return true;
    };
    const answer = await f.service.allow(id);
    expect([label, answer.standing]).toEqual([label, standing]);
    expect([label, (await f.service.list())[0]?.state]).toEqual([label, listed]);
  }
});

test('a handle read that throws while the Mailbox settles is a stopped ferret, not a gone refusal', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.ports.tell = async () => {
    f.ports.launch = async () => {
      throw new Error('registry down');
    };
    return true;
  };
  expect(await f.service.allow(id)).toMatchObject({ told: true, standing: 'stopped' });
});

test('r1-2 an unused grant is restored exactly once with its original deadline', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  const allowed = structuredClone(f.rows()[id]);
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(true);
  f.advance(10_000);
  await f.service.restore(id);
  expect(f.rows()[id]).toEqual(allowed);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(true);
  await f.service.pressed(id);
  await f.service.restore(id);
  expect(f.rows()[id]!.state).toBe('pressed');
});
for (const why of ['expired', 'relaunched', 'dropped', 'restart'] as const)
  test('r1-2 never restores an unused allowance after ' + why, async () => {
    const f = fixture();
    const id = (await f.remember())!;
    await f.service.allow(id);
    await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin');
    if (why === 'expired') f.advance(15 * 60_000);
    if (why === 'relaunched') f.launch('launch-2');
    if (why === 'dropped') f.service.dropFerret('ferret-1');
    await (why === 'restart' ? new CommandOverrules(f.ports) : f.service).restore(id);
    expect(f.rows()[id]!.state).toBe('used');
    expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  });

test('a failed give-back write stays a silent pending release, finished before the grant is matched, with its exact deadline', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  const allowed = structuredClone(f.rows()[id]);
  await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin');
  const write = f.ports.store.write;
  let refuse = 2;
  f.ports.store.write = async rows => {
    if (refuse-- > 0) throw new Error('state unavailable');
    await write(rows);
  };
  f.advance(10_000);
  await f.service.restore(id);
  expect(f.rows()[id]!.state).toBe('used');
  // A second failed write is still pending, and the grant is not offered while the row is spent.
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  expect(f.rows()[id]).toEqual(allowed);
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(true);
});

test('a pending release is dropped when the grant ends, the ferret relaunches, or the key was sent', async () => {
  for (const why of ['expired', 'relaunched', 'pressed'] as const) {
    const f = fixture();
    const id = (await f.remember())!;
    await f.service.allow(id);
    await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin');
    const write = f.ports.store.write;
    let refuse = true;
    f.ports.store.write = async rows => {
      if (refuse) throw new Error('state unavailable');
      await write(rows);
    };
    await f.service.restore(id);
    refuse = false;
    if (why === 'expired') f.advance(15 * 60_000);
    if (why === 'relaunched') f.launch('launch-2');
    if (why === 'pressed') await f.service.pressed(id);
    expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
    expect(f.rows()[id]!.state).toBe(why === 'pressed' ? 'pressed' : 'used');
  }
});
