import { expect, test } from 'bun:test';
import {
  CommandOverrules,
  type CommandRefusals,
  type CommandOverrulePorts,
} from '../../daemon/lib/command-overrules.ts';

const DAY = 86_400_000;
function fixture() {
  let now = 1_800_000_000_000;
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
    id: () => `refusal-${++number}`,
    launch: async () => launch,
    digest: async command => `digest:${command}`,
    mask: async command => command.replaceAll('PRIVATE', '[masked]'),
    tell: async (_ferret, note) => {
      notes.push(note);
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
    },
    clock: (value: number) => {
      now = value;
    },
    launch: (value?: string) => {
      launch = value;
    },
    rows: () => rows,
    seed: (value: CommandRefusals) => {
      rows = value;
    },
    remember: () => service.remember('ferret-1', 'launch-1', 'git push PRIVATE'),
  };
}

test('a refusal retains only its digest and masked display text and exposes neither digest nor launch', async () => {
  const f = fixture();
  const id = await f.remember();
  expect(id).toBe('refusal-1');
  expect(f.rows()[id!]!.masked).toBe('git push [masked]');
  const shown = await f.service.list();
  expect(shown).toEqual([
    { id: id!, ferret: 'ferret-1', command: 'git push [masked]', at: 1_800_000_000_000, state: 'refused' },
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
    expect(text).not.toContain('PRIVATE');
  };
  await f.service.allow(id);
  expect((await f.service.list())[0]?.state).toBe('allowed');
  expect((await f.service.list())[0]?.until).toBe(1_800_000_900_000);
  f.advance(60_000);
  await f.service.allow(id);
  expect((await f.service.list())[0]?.until).toBe(1_800_000_900_000);
});

test('only exact command bytes, ferret and launch match an allowed refusal', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push PRIVATE')).toBeUndefined();
  await f.service.allow(id);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push PRIVATE')).toBe(id);
  expect(await f.service.matching('ferret-2', 'launch-1', 'git push PRIVATE')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-2', 'git push PRIVATE')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git  push PRIVATE')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push PRIVATE ')).toBeUndefined();
});

test('an allowed Yes is durably spent exactly once before its caller may press', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  await f.service.allow(id);
  expect(
    await Promise.all([
      f.service.take(id, 'ferret-1', 'launch-1', 'git push PRIVATE'),
      f.service.take(id, 'ferret-1', 'launch-1', 'git push PRIVATE'),
    ]),
  ).toEqual([true, false]);
  expect(f.rows()[id]?.state).toBe('used');
  expect(await new CommandOverrules(f.ports).matching('ferret-1', 'launch-1', 'git push PRIVATE')).toBeUndefined();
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
        wrong === 'bytes' ? 'git push private' : 'git push PRIVATE',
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
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push PRIVATE')).toBe(id);
  f.advance(1);
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push PRIVATE')).toBe(false);
  expect((await f.service.list())[0]?.state).toBe('expired');
});

test('an unallowed refusal expires at exactly 24 hours', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.advance(DAY);
  await expect(f.service.allow(id)).rejects.toThrow('expired');
  expect((await f.service.list())[0]?.state).toBe('expired');
});

for (const next of [undefined, 'another-launch']) {
  test(`end or relaunch (${next}) revokes both refused and allowed rows`, async () => {
    const f = fixture();
    const first = (await f.remember())!;
    const second = (await f.remember())!;
    await f.service.allow(second);
    f.launch(next);
    await expect(f.service.allow(first)).rejects.toThrow('another launch');
    expect(await f.service.take(second, 'ferret-1', 'launch-1', 'git push PRIVATE')).toBe(false);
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
  await f.remember();
  f.ports.id = () => 'refusal-1';
  await expect(f.remember()).rejects.toThrow('gone');
  f.clock(Number.NaN);
  await expect(f.service.list()).rejects.toThrow('gone');
});

test('a clock moved before a refusal and a malformed allowed deadline fail closed', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  f.clock(1);
  expect((await f.service.list())[0]?.state).toBe('expired');
  const row = f.rows()[id]!;
  f.seed({ malformed: { ...row, at: 0, state: 'allowed' } });
  expect(await f.service.take('malformed', 'ferret-1', 'launch-1', 'git push PRIVATE')).toBe(false);
});

test('retention and the receipt bound refuse new receipts without granting or discarding live old ones', async () => {
  const f = fixture();
  const id = (await f.remember())!;
  const row = f.rows()[id]!;
  f.seed(Object.fromEntries(Array.from({ length: 1_024 }, (_, i) => [String(i), row])));
  expect(await f.remember()).toBeUndefined();
  expect(Object.keys(f.rows())).toHaveLength(1_024);
  f.advance(2 * DAY);
  expect(await f.remember()).toBe('refusal-2');
  expect(Object.keys(f.rows())).toEqual(['refusal-2']);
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
  await expect(f.service.take(id, 'ferret-1', 'launch-1', 'git push PRIVATE')).rejects.toThrow('unavailable');
});
