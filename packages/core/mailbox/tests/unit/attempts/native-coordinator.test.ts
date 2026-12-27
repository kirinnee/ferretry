import { expect, test } from 'bun:test';
import { SEND_TEXT_MAX_BYTES, type FerretsApi, type TailEvent, type TailRecord } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { parseSessionId, type LedgerRecord, type SendLedger, type SendSettlement } from '../../../contract/index.ts';
import { NativeCoordinator } from '../../../daemon/lib/attempts/native-coordinator.ts';
import { AttemptStoreFull, FULL_SENTENCE } from '../../../daemon/adapters/attempt-store.ts';
import { nativePublication } from '../../../daemon/lib/attempts/native-publication.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { isFinished, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { MemoryStore, rig, flush } from './support.ts';

const encodedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8') + 1;

class Store extends MemoryStore {
  full = false;
  fillOnSend: string | undefined;
  releaseAfterRefusal = false;
  limit = Infinity;
  afterPut = (_entry: SendEntry) => {};
  liveBytes = () => [...this.entries.values()].reduce((total, entry) => total + encodedBytes(entry), 0);
  refusal = (bytes: number) => (this.full || this.liveBytes() + 4 * bytes > this.limit ? FULL_SENTENCE : undefined);
  changed = () => {};
  override async put(entry: SendEntry): Promise<void> {
    if (entry.sendId === this.fillOnSend) this.full = true;
    if (!this.entries.has(entry.sendId) && this.refusal(encodedBytes(entry)) !== undefined) {
      if (this.releaseAfterRefusal) this.full = false;
      throw new AttemptStoreFull();
    }
    await super.put(isFinished(entry) ? { ...entry, projectionPending: true } : entry);
    this.afterPut(entry);
    this.changed();
  }
  pendingProjections = async () => [...this.entries.values()].filter(entry => entry.projectionPending === true);
  async acknowledgeProjection(expected: SendEntry): Promise<boolean> {
    if (this.entries.get(expected.sendId) !== expected) return false;
    const { projectionPending: _pending, ...row } = expected;
    this.entries.set(row.sendId, row);
    return true;
  }
}

function world(harnessName = 'codex') {
  const id = parseSessionId('invented-ferret');
  const upstream = rig();
  upstream.ledger.dispose();
  const store = new Store();
  const clock = fixedClock();
  let linked = true;
  let followed = true;
  let remote = false;
  let broken = false;
  let identity: string | undefined = 'invented-process';
  let channelRead = async (): Promise<'app-server' | undefined> => 'app-server';
  let processRead = async () => identity;
  const rows: LedgerRecord[] = [];
  let records: TailRecord[] = [];
  let listeners = new Set<(event: TailEvent) => void>();
  const resumed: string[] = [];
  const aliases: string[] = [];
  const warns: string[] = [];
  const notices: string[] = [];
  const settle = async (_id: string, sendId: string, patch: SendSettlement) => {
    const index = rows.findIndex(row => row.sendId === sendId);
    if (index < 0) return undefined;
    rows[index] = { ...rows[index]!, ...patch };
    return rows[index];
  };
  const ledger = {
    list: async () => [...rows],
    settle,
    accept: async (_id: string, row: LedgerRecord) => {
      const prior = rows.find(value => value.sendId === row.sendId);
      if (prior !== undefined) return { record: prior, created: false };
      rows.push(row);
      return { record: row, created: true };
    },
  } as unknown as SendLedger;
  const makeView = () => {
    const pool = listeners;
    const snapshot = records;
    return {
      all: () => snapshot,
      subscribe: (listener: (event: TailEvent) => void) => {
        pool.add(listener);
        return () => {
          pool.delete(listener);
        };
      },
    };
  };
  let view = makeView();
  const port = {
    deliver: upstream.port.deliver.bind(upstream.port),
    onSettled: upstream.port.onSettled.bind(upstream.port),
    onProof: upstream.port.onProof.bind(upstream.port),
    up: () => linked,
    onDrained: () => () => {},
  };
  const harness = {
    deliveryChannel: async () => await channelRead(),
    processIdentity: async () => await processRead(),
  };
  let harnessRead = async (): Promise<typeof harness | undefined> => harness;
  const ferrets = {
    get: async () => ({ id, harness: harnessName, ...(remote ? { machine: 'invented-other-host' } : {}) }),
    harness: async () => await harnessRead(),
    tailView: () => (followed ? view : undefined),
    tailSend: () => port,
  } as unknown as Pick<FerretsApi, 'get' | 'harness' | 'tailView' | 'tailSend'>;
  const publication = nativePublication({
    ferrets,
    ledger,
    notify: async (_sender, _ferret, row) => {
      notices.push(row.sendId);
    },
    arrived: async () => undefined,
  });
  const create = (options: Partial<ConstructorParameters<typeof NativeCoordinator>[0]> = {}) => {
    const coordinator = new NativeCoordinator({
      ferrets,
      ledger,
      clock,
      proofWindowMs: 1000,
      open: async () => {
        if (broken) throw new Error('invented unreadable store');
        return store;
      },
      resume: async (_ferret, sendId) => {
        resumed.push(sendId);
        await settle(id, sendId, { untyped: undefined });
        return { ferret: id, sendId, disposition: 'sent', fate: 'accepted' };
      },
      project: publication.project,
      alias: async (_ferret, proof) => {
        aliases.push(proof.key);
      },
      warn: text => {
        warns.push(text);
      },
      ...options,
    });
    store.changed = () => coordinator.changed(id);
    return coordinator;
  };
  const row = (sendId: string, patch: Partial<LedgerRecord> = {}): LedgerRecord => ({
    sendId,
    acceptedAt: clock.now(),
    acceptedTurn: 0,
    message: 'Invented words.',
    matchText: 'Invented words.',
    senderKind: 'daemon',
    path: 'native-inline',
    fate: 'accepted',
    ...patch,
  });
  return {
    id,
    store,
    clock,
    rows,
    row,
    create,
    requests: upstream.port.requests,
    resumed,
    aliases,
    warns,
    notices,
    port: upstream.port,
    ferrets,
    records,
    receipt: (record: TailRecord) => {
      records.push(record);
      for (const listener of listeners) listener({ type: 'record', record });
    },
    replaceView: () => {
      records = [];
      listeners = new Set();
      view = makeView();
    },
    followed: (value: boolean) => {
      followed = value;
    },
    linked: (value: boolean) => {
      linked = value;
    },
    remote: () => {
      remote = true;
    },
    broken: (value = true) => {
      broken = value;
    },
    channel: (read: typeof channelRead) => {
      channelRead = read;
    },
    identity: (value: string | undefined) => {
      identity = value;
    },
    noIdentity: () => {
      identity = undefined;
    },
    hangProcess: () => {
      processRead = async () => await new Promise<string | undefined>(() => {});
    },
    hangHarness: () => {
      harnessRead = async () => await new Promise<typeof harness>(() => {});
    },
    noHarness: () => {
      harnessRead = async () => undefined;
    },
  };
}

async function preparedSize(sendId: string, patch: Partial<LedgerRecord>): Promise<number> {
  const w = world();
  const c = w.create();
  let size = 0;
  w.store.afterPut = entry => {
    if (entry.attempts.at(-1)?.phase === 'prepared') size = encodedBytes(entry);
  };
  try {
    await c.offer(w.id, w.row(sendId, patch));
    expect(size).toBeGreaterThan(0);
    return size;
  } finally {
    c.dispose();
  }
}

async function tick(w: ReturnType<typeof world>, count: number, milliseconds = 1000): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await w.clock.advance(milliseconds);
    await flush();
  }
}

for (const roomy of [true, false])
  test(`REMOTE launch read hiccup cannot prepare B past missing A, roomy=${roomy}`, async () => {
    const big = { message: 'B'.repeat(4000), matchText: 'B' };
    const small = { message: 's', matchText: 's' };
    const a = await preparedSize('A', big);
    const b = await preparedSize('B', small);
    const w = world();
    w.remote();
    let c = w.create();
    try {
      w.linked(false);
      expect(await c.offer(w.id, w.row('A', big))).toMatchObject({ disposition: 'queued' });
      expect(await c.offer(w.id, w.row('B', small))).toMatchObject({ disposition: 'queued' });
      await tick(w, 5);
      expect(await w.store.get('A')).toBeUndefined();
      expect(await w.store.get('B')).toBeUndefined();
      w.store.limit = roomy ? Infinity : 4 * a + b - 1;
      let reads = 0;
      w.channel(async () => (++reads === 1 ? undefined : 'app-server'));
      w.linked(true);
      await tick(w, 1);
      const youngerAfterHiccup = await w.store.get('B');
      await tick(w, 3600);
      c.dispose();
      c = w.create();
      c.changed(w.id);
      await tick(w, 3600);
      expect(w.requests.map(request => request.sendId)).toEqual(['A', 'B']);
      expect(youngerAfterHiccup).toBeUndefined();
      expect(w.resumed).toEqual([]);
      expect(w.warns).not.toContain(FULL_SENTENCE);
    } finally {
      c.dispose();
    }
  });

test('LOCAL launch read hiccup keeps B behind capacity-held A and an unanswered Z', async () => {
  const big = { message: 'B'.repeat(4000), matchText: 'B' };
  const small = { message: 's', matchText: 's' };
  const a = await preparedSize('A', big);
  const b = await preparedSize('B', small);
  const w = world();
  let c = w.create();
  try {
    await c.offer(w.id, w.row('Z', { message: 'z', matchText: 'z' }));
    expect(w.requests.map(request => request.sendId)).toEqual(['Z']);
    w.store.fillOnSend = 'A';
    expect(await c.offer(w.id, w.row('A', big))).toMatchObject({ disposition: 'queued' });
    w.store.fillOnSend = undefined;
    w.store.full = false;
    w.store.limit = 4 * a - 1;
    expect(await c.offer(w.id, w.row('B', small))).toMatchObject({ disposition: 'queued' });
    await tick(w, 3);
    expect(await w.store.get('B')).toBeUndefined();
    let reads = 0;
    w.channel(async () => (++reads === 1 ? undefined : 'app-server'));
    await tick(w, 121); // Z's settlement deadline releases its unanswered hand.
    w.store.limit = encodedBytes((await w.store.get('Z'))!) + 4 * a + b - 1;
    await tick(w, 3600);
    c.dispose();
    c = w.create();
    c.changed(w.id);
    await tick(w, 3600);
    expect(w.requests.map(request => request.sendId)).toEqual(['Z', 'A', 'B']);
    expect(w.resumed).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a proof that comes after everything settled still turns the unconfirmed row to delivered, with no other work to wake it', async () => {
  const w = world();
  const c = w.create();
  const fate = () => w.rows.map(row => row.fate);
  try {
    await c.offer(w.id, w.row('A'));
    w.port.settle(w.requests[0]!, { result: 'unknown', reason: 'Invented lost answer.', key: 'invented-key' });
    await tick(w, 5);
    expect(fate()).toEqual(['unaccounted']);
    w.receipt({
      recordId: 'invented-record',
      version: { epoch: 1, seq: 1 },
      kind: 'user',
      text: 'Invented words.',
      at: w.clock.now(),
      sent: { key: 'invented-key', via: 'transcript' },
    });
    await tick(w, 5);
    expect(fate()).toEqual(['delivered']);
    expect(w.requests).toHaveLength(1);
  } finally {
    c.dispose();
  }
});

const shownRecord = (w: ReturnType<typeof world>): TailRecord => ({
  recordId: 'invented-record',
  version: { epoch: 1, seq: 1 },
  kind: 'user',
  text: 'Invented words.',
  at: w.clock.now(),
  sent: { key: 'invented-key', via: 'transcript' },
});

/** One send whose answer was lost, then a daemon that went down before the message was shown. */
async function downBeforeShown() {
  const w = world();
  const before = w.create();
  await before.offer(w.id, w.row('A'));
  w.port.settle(w.requests[0]!, { result: 'unknown', reason: 'Invented lost answer.', key: 'invented-key' });
  await tick(w, 5);
  expect(w.rows.map(row => row.fate)).toEqual(['unaccounted']);
  before.dispose();
  w.followed(false);
  w.receipt(shownRecord(w));
  return w;
}

for (const hiccup of [false, true])
  test(`a message shown while the daemon was down is delivered once the Tail is followed${hiccup ? ', a store hiccup included' : ''}`, async () => {
    const w = await downBeforeShown();
    const c = w.create();
    try {
      // The boot look, before the Tail host is up; asked twice, it keeps one later look.
      await c.trackerRows(w.id, w.rows);
      await c.trackerRows(w.id, w.rows);
      await tick(w, 5);
      expect(w.rows.map(row => row.fate)).toEqual(['unaccounted']);
      if (hiccup) w.broken();
      w.followed(true);
      await tick(w, 10);
      if (hiccup) {
        expect(w.rows.map(row => row.fate)).toEqual(['unaccounted']);
        w.broken(false);
        await tick(w, 20);
      }
      expect(w.rows.map(row => row.fate)).toEqual(['delivered']);
      expect(w.requests).toHaveLength(1);
    } finally {
      c.dispose();
    }
  });

test('a ferret whose Tail never comes back is looked for a bounded number of times, and not at all once forgotten', async () => {
  const w = await downBeforeShown();
  let looks = 0;
  const counting = { ...w.ferrets, tailView: () => void looks++ } as unknown as typeof w.ferrets;
  const c = w.create({ ferrets: counting });
  try {
    await c.trackerRows(w.id, w.rows);
    const asked = looks;
    await tick(w, 1200);
    expect(looks - asked).toBe(8);
    await c.trackerRows(w.id, w.rows);
    c.forget(w.id);
    const forgotten = looks;
    await tick(w, 1200);
    expect(looks).toBe(forgotten);
  } finally {
    c.dispose();
  }
});

test('ordinary B waits for A preparation without a capacity warning or a one-second retry', async () => {
  const w = world();
  let release!: () => void;
  const preparing = new Promise<void>(resolve => {
    release = resolve;
  });
  let first = true;
  const c = w.create({
    mask: async text => {
      if (first) {
        first = false;
        await preparing;
      }
      return text;
    },
  });
  try {
    const a = c.offer(w.id, w.row('A'));
    await flush();
    expect(w.rows.map(row => row.sendId)).toEqual(['A']);
    expect(await c.offer(w.id, w.row('B'))).toMatchObject({ disposition: 'queued' });
    expect(await w.store.get('B')).toBeUndefined();
    release();
    await a;
    await tick(w, 5, 0);
    expect(w.requests.map(request => request.sendId)).toEqual(['A', 'B']);
    expect(w.warns).toEqual([]);
  } finally {
    release();
    c.dispose();
  }
});

for (const fate of ['delivered', 'cancelled', 'taken back'] as const)
  test(`a missing row ${fate} during admission does not stop repair of the next row`, async () => {
    const w = world();
    const c = w.create();
    let first = true;
    w.channel(async () => {
      if (!first) return 'app-server';
      first = false;
      const patch: Partial<LedgerRecord> = fate === 'taken back' ? { owner: 'mailbox', untyped: true } : { fate };
      w.rows[0] = { ...w.rows[0]!, ...patch };
      return undefined;
    });
    try {
      w.rows.push(w.row('A', { owner: 'tail' }), w.row('B', { owner: 'tail' }));
      c.changed(w.id);
      await tick(w, 5, 0);
      expect(await w.store.get('B')).toBeDefined();
      if (fate === 'taken back') expect(w.resumed).toEqual(['A', 'B']);
      else expect(w.requests.map(request => request.sendId)).toEqual(['B']);
      expect(w.warns).toEqual([]);
    } finally {
      c.dispose();
    }
  });

for (const source of ['full', 'no channel', 'remote link down', 'read failed', 'crash before append'])
  for (const restart of [false, true])
    test(`rule R holds for ${source}, restart=${restart}`, async () => {
      const w = world();
      w.remote();
      let c = w.create();
      const prepared: string[] = [];
      const violations: string[] = [];
      w.store.afterPut = entry => {
        if (entry.attempts.at(-1)?.phase !== 'prepared' || prepared.includes(entry.sendId)) return;
        prepared.push(entry.sendId);
        for (const row of w.rows.slice(
          0,
          w.rows.findIndex(row => row.sendId === entry.sendId),
        ))
          if (
            row.owner === 'tail' &&
            (row.fate === 'accepted' || row.fate === 'queued') &&
            !w.store.entries.has(row.sendId)
          )
            violations.push(`${entry.sendId} before ${row.sendId}`);
      };
      try {
        if (source === 'full') w.store.fillOnSend = 'A';
        if (source === 'no channel') w.channel(async () => undefined);
        if (source === 'remote link down') w.linked(false);
        if (source === 'read failed') w.broken();
        if (source === 'crash before append') w.rows.push(w.row('A', { owner: 'tail' }));
        else expect(await c.offer(w.id, w.row('A'))).toMatchObject({ disposition: 'queued' });
        expect(await c.offer(w.id, w.row('B'))).toMatchObject({ disposition: 'queued' });
        if (source !== 'crash before append') await tick(w, 5);
        expect(await w.store.get('A')).toBeUndefined();
        expect(await w.store.get('B')).toBeUndefined();
        expect(w.requests).toEqual([]);
        if (source !== 'full') expect(w.warns).not.toContain(FULL_SENTENCE);
        w.store.fillOnSend = undefined;
        w.store.full = false;
        w.channel(async () => 'app-server');
        w.linked(true);
        w.broken(false);
        if (restart) {
          c.dispose();
          c = w.create();
        }
        c.changed(w.id);
        await tick(w, 3600);
        expect(prepared).toEqual(['A', 'B']);
        expect(violations).toEqual([]);
        expect(w.requests.map(request => request.sendId)).toEqual(['A', 'B']);
        expect(w.resumed).toEqual([]);
      } finally {
        c.dispose();
      }
    });

test('a remote ferret cannot enter ordinary Mailbox acceptance or resume a local untyped row', async () => {
  const w = world();
  w.remote();
  const c = w.create();
  try {
    await expect(c.acceptMailbox(w.id, w.row('invented-new'))).rejects.toThrow('cannot use the local send path');
    w.rows.push(w.row('invented-held', { owner: 'mailbox', untyped: true }));
    await c.trackerRows(w.id, w.rows);
    await w.clock.advance(0);
    await flush();
    expect(w.resumed).toEqual([]);
    expect(w.rows[0]?.untyped).toBe(true);
  } finally {
    c.dispose();
  }
});

test('a capacity race holds its missing row without blocking older link-cycle recovery', async () => {
  const w = world();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-handed'));
    w.linked(false);
    c.changed(w.id);
    await w.clock.advance(0);
    await flush();
    w.linked(true);
    w.store.fillOnSend = 'invented-full';
    expect(await c.offer(w.id, w.row('invented-full'))).toMatchObject({ disposition: 'queued' });
    expect(await w.store.get('invented-full')).toBeUndefined();
    await w.clock.advance(1000);
    await flush();
    expect((await w.store.get('invented-handed'))?.attempts.at(-1)?.phase).toBe('unconfirmed');
    expect(w.warns).toContain(FULL_SENTENCE);
    expect(w.rows.find(row => row.sendId === 'invented-full')?.owner).toBe('tail');
    expect(w.requests).toHaveLength(1);
    w.store.fillOnSend = undefined;
    w.store.full = false;
    await w.clock.advance(1000);
    await flush();
    expect(w.requests.map(request => request.sendId)).toEqual(['invented-handed', 'invented-full']);
  } finally {
    c.dispose();
  }
});

test('offer refuses the encoded prepared entry before accepting ownership', async () => {
  const w = world();
  const c = w.create();
  try {
    const row = w.row('invented-short', { message: 'x', matchText: 'x' });
    w.store.limit = 4 * encodedBytes({ ...row, owner: 'tail' }) + 1;
    await expect(c.offer(w.id, row)).rejects.toThrow(FULL_SENTENCE);
    expect(w.rows).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

for (const source of ['offer race', 'crash before offer', 'crash before repair', 'repair write race'])
  test(`capacity-held Tail rows prepare oldest-first after ${source}, including restart`, async () => {
    const w = world();
    let c = w.create();
    const big = { message: 'B'.repeat(4000), matchText: 'B' };
    const small = { message: 's', matchText: 's' };
    const sizes: number[] = [];
    // Measure the real prepared writes, rather than estimating from the smaller public rows.
    for (const [sendId, patch] of [
      ['A', big],
      ['B', small],
    ] as const) {
      const probe = world();
      const coordinator = probe.create();
      probe.store.afterPut = entry => {
        if (entry.attempts.at(-1)?.phase === 'prepared') sizes.push(encodedBytes(entry));
      };
      try {
        await coordinator.offer(probe.id, probe.row(sendId, patch));
      } finally {
        coordinator.dispose();
      }
    }
    const [a, b] = sizes as [number, number];
    try {
      if (source === 'offer race') {
        w.store.fillOnSend = 'A';
        expect(await c.offer(w.id, w.row('A', big))).toMatchObject({ disposition: 'queued' });
        w.store.fillOnSend = undefined;
        w.store.full = false;
      } else w.rows.push(w.row('A', { ...big, owner: 'tail' }));
      w.store.limit = 4 * a - 1; // A cannot fit yet, but B's own prepared entry could fit.
      if (source === 'crash before repair' || source === 'repair write race')
        w.rows.push(w.row('B', { ...small, owner: 'tail' }));
      else expect(await c.offer(w.id, w.row('B', small))).toMatchObject({ disposition: 'queued' });
      if (source === 'repair write race') {
        w.store.limit = Infinity;
        w.store.fillOnSend = 'A';
        w.store.releaseAfterRefusal = true;
      }
      c.changed(w.id);
      for (let i = 0; i < 120; i += 1) {
        await w.clock.advance(1000);
        await flush();
      }
      const youngerWhileFull = await w.store.get('B');
      expect(w.requests).toEqual([]);
      expect(await w.store.get('A')).toBeUndefined();
      expect(w.warns).toContain(FULL_SENTENCE);
      c.dispose();
      c = w.create();
      w.store.fillOnSend = undefined;
      // A alone now fits; a prepared B would consume the last byte A needs, permanently.
      w.store.limit = 4 * a + b - 1;
      c.changed(w.id);
      for (let i = 0; i < 3600; i += 1) {
        await w.clock.advance(1000);
        await flush();
      }
      expect(w.requests.map(request => request.sendId)).toEqual(['A', 'B']);
      expect(youngerWhileFull).toBeUndefined();
      expect(w.resumed).toEqual([]);
    } finally {
      c.dispose();
    }
  });

for (const race of [false, true])
  test(`a full missing row cannot stall an older prepared send, capacity race=${race}`, async () => {
    const w = world();
    const c = w.create();
    try {
      w.store.afterPut = entry => {
        if (entry.sendId === 'invented-prepared' && entry.attempts.at(-1)?.phase === 'prepared') w.linked(false);
      };
      await c.offer(w.id, w.row('invented-prepared'));
      expect((await w.store.get('invented-prepared'))?.attempts.at(-1)?.phase).toBe('prepared');
      w.linked(true);
      const big = w.row('invented-big', { message: 'x', matchText: 'x' });
      const limit = w.store.liveBytes() + 4 * encodedBytes({ ...big, owner: 'tail' }) + 1;
      // Lose capacity between the offer preflight and the prepared write.
      w.store.fillOnSend = big.sendId;
      expect(await c.offer(w.id, big)).toMatchObject({ disposition: 'queued' });
      w.store.fillOnSend = undefined;
      w.store.full = false;
      w.store.limit = limit;
      if (race) {
        // Repeatedly fill after the repair preflight, then free that competing capacity after its refusal.
        w.store.limit = Infinity;
        w.store.fillOnSend = big.sendId;
        w.store.releaseAfterRefusal = true;
      }
      for (let i = 0; i < 600; i += 1) {
        await w.clock.advance(1000);
        await flush();
      }
      expect(w.requests.map(request => request.sendId)).toEqual(['invented-prepared']);
      expect(w.rows.find(row => row.sendId === big.sendId)).toMatchObject({ owner: 'tail', fate: 'accepted' });
      expect(await w.store.get(big.sendId)).toBeUndefined();
      expect(w.warns).toContain(FULL_SENTENCE);
      w.store.fillOnSend = undefined;
      w.store.limit = Infinity;
      for (let i = 0; i < 10; i += 1) {
        await w.clock.advance(1000);
        await flush();
      }
      expect(w.requests.map(request => request.sendId)).toEqual(['invented-prepared', big.sendId]);
    } finally {
      c.dispose();
    }
  });

test('an ordinary resume that declines retains its place instead of releasing the next row', async () => {
  const w = world();
  const resumed: string[] = [];
  const c = w.create({
    resume: async (_id, sendId) => {
      resumed.push(sendId);
      return undefined;
    },
  });
  try {
    w.rows.push(
      w.row('invented-first', { owner: 'mailbox', untyped: true }),
      w.row('invented-second', { owner: 'mailbox', untyped: true }),
    );
    await c.trackerRows(w.id, w.rows);
    await w.clock.advance(0);
    await flush();
    expect(resumed).toEqual(['invented-first']);
    expect(w.rows.every(row => row.untyped)).toBe(true);
  } finally {
    c.dispose();
  }
});

test('unreadable open and failed entry reads are unknown to owned acts, and cannot grant Retry', async () => {
  const w = world();
  w.broken();
  const c = w.create();
  try {
    expect(await c.inspect(w.id, 'invented-missing', async value => value.checked)).toBe(false);
    await expect(c.admitRetry(w.id, 'invented-missing')).rejects.toThrow('no longer grants');
    const readable = w.create({ open: async () => w.store });
    const get = w.store.get.bind(w.store);
    w.store.get = async () => {
      throw new Error('invented entry read failure');
    };
    try {
      expect(await readable.inspect(w.id, 'invented-missing', async value => value.checked)).toBe(false);
    } finally {
      w.store.get = get;
      readable.dispose();
    }
  } finally {
    c.dispose();
  }
});

test('a missing live harness declines admission without a physical hand', async () => {
  const w = world();
  w.noHarness();
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-no-harness'))).toBeUndefined();
    expect(w.rows).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a recovery read failure disposes the incomplete graph and leaves ordinary acceptance available', async () => {
  const w = world();
  w.store.snapshot = async () => {
    throw new Error('invented recovery read failure');
  };
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-recovery'))).toBeUndefined();
    expect(w.requests).toEqual([]);
    expect(w.rows).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('forget while a graph open fails handles the rejection without retaining a delivery listener', async () => {
  const w = world();
  let fail!: (error: Error) => void;
  const c = w.create({
    open: async () =>
      await new Promise<Store>((_resolve, reject) => {
        fail = reject;
      }),
  });
  try {
    const offer = c.offer(w.id, w.row('invented-opening'));
    await flush();
    c.forget(w.id);
    fail(new Error('invented open failure after forget'));
    expect(await offer).toBeUndefined();
    expect(w.requests).toEqual([]);
    expect(w.port.listeners()).toBe(0);
  } finally {
    c.dispose();
  }
});

test('an exact late alias for an already canonical Main receipt reaches the publication callback', async () => {
  const w = world();
  w.rows.push(
    w.row('invented-delivered', {
      owner: 'tail',
      fate: 'delivered',
      evidence: {
        key: 'invented-canonical',
        harness: 'codex',
        kind: 'response_item',
        proof: 'normal-user-record',
        observedAt: w.clock.now(),
        shapeVersion: 1,
        matchedTurn: 0,
        tier: 'queue-file-id',
      },
    }),
  );
  const c = w.create();
  try {
    await c.trackerRows(w.id, w.rows);
    w.port.proof({ key: 'invented-late-alias', recordId: 'invented-canonical', via: 'protocol-echo' });
    await flush();
    await w.clock.advance(0);
    await flush();
    expect(w.aliases).toEqual(['invented-late-alias']);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('the coordinator publishes an exact native receipt with its canonical name and explicit key alias', async () => {
  const w = world();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-native-positive'));
    const request = w.requests[0]!;
    w.port.settle(request, { result: 'acked', key: 'invented-native-key' });
    w.receipt({
      recordId: 'invented-native-record',
      kind: 'user',
      version: { epoch: 1, seq: 1 },
      at: w.clock.now(),
      sent: { key: 'invented-native-key', via: 'protocol-echo' },
    });
    await flush();
    await w.clock.advance(0);
    await flush();
    expect(w.rows[0]).toMatchObject({
      fate: 'delivered',
      evidence: { key: 'invented-native-record' },
      evidenceAliases: ['invented-native-key'],
    });
    expect(w.requests).toHaveLength(1);
    expect(w.notices).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('forget during a failed store open handles its rejection and cannot hand the old send into a new graph', async () => {
  const w = world();
  let entered!: () => void;
  let fail!: (error: Error) => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const opening = new Promise<Store>((_resolve, reject) => {
    fail = reject;
  });
  let opens = 0;
  const c = w.create({
    open: async () => {
      if (++opens > 1) return w.store;
      entered();
      return await opening;
    },
  });
  try {
    const offered = c.offer(w.id, w.row('invented-forgotten'));
    await started;
    c.forget(w.id);
    fail(new Error('invented store open failure'));
    expect(await offered).toBeUndefined();
    await flush();
    expect(w.rows).toEqual([]);
    expect(w.requests).toEqual([]);
    expect(w.port.listeners()).toBe(0);
    await c.offer(w.id, w.row('invented-new-graph'));
    expect(w.requests.map(request => request.sendId)).toEqual(['invented-new-graph']);
  } finally {
    c.dispose();
  }
});

test('forget during recovery prevents a newly completed graph from ever handing bytes', async () => {
  const w = world();
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>(resolve => {
    entered = resolve;
  });
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const snapshot = w.store.snapshot.bind(w.store);
  w.store.snapshot = async () => {
    entered();
    await held;
    return await snapshot();
  };
  const c = w.create();
  try {
    const offer = c.offer(w.id, w.row('invented-recovering'));
    await reading;
    c.forget(w.id);
    release();
    expect(await offer).toBeUndefined();
    expect(w.requests).toEqual([]);
    expect(w.port.listeners()).toBe(0);
  } finally {
    release();
    c.dispose();
  }
});

for (const phase of ['prepared', 'acked'] as const)
  test(`a refused later send returns at its place behind an older Tail ${phase} row`, async () => {
    const w = world();
    w.noIdentity();
    w.rows.push(w.row('invented-older', { owner: 'tail' }), w.row('invented-refused', { owner: 'tail' }));
    await w.store.put({
      sendId: 'invented-older',
      order: ['app-server'],
      text: 'Invented older words.',
      attempts: [{ n: 1, channel: 'app-server', phase, at: w.clock.now(), key: 'invented-older-key' }],
    });
    await w.store.put({
      sendId: 'invented-refused',
      order: ['app-server'],
      projectionPending: true,
      attempts: [{ n: 1, channel: 'app-server', phase: 'refused', at: w.clock.now() }],
    });
    const c = w.create();
    try {
      await c.trackerRows(w.id, w.rows);
      await w.clock.advance(0);
      await flush();
      expect(w.rows[1]?.owner).toBe('mailbox');
      expect(w.resumed).toEqual(phase === 'acked' ? ['invented-refused'] : []);
      expect(w.requests).toEqual([]);
    } finally {
      c.dispose();
    }
  });

test('a refused send also remains behind an earlier untouched Mailbox row', async () => {
  const w = world();
  const resumed: string[] = [];
  w.rows.push(
    w.row('invented-older-mailbox', { owner: 'mailbox', untyped: true }),
    w.row('invented-refused', { owner: 'tail' }),
  );
  await w.store.put({
    sendId: 'invented-refused',
    order: ['app-server'],
    projectionPending: true,
    attempts: [{ n: 1, channel: 'app-server', phase: 'refused', at: w.clock.now() }],
  });
  const c = w.create({
    resume: async (_id, sendId) => {
      resumed.push(sendId);
      return undefined;
    },
  });
  try {
    await c.trackerRows(w.id, w.rows);
    await w.clock.advance(0);
    await flush();
    expect(w.rows[1]?.owner).toBe('mailbox');
    expect(resumed).not.toContain('invented-refused');
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a native admission accepts one durable Tail owner and repeated offers never hand twice', async () => {
  const w = world();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-send'));
    await c.offer(w.id, w.row('invented-send'));
    expect(w.rows[0]?.owner).toBe('tail');
    expect(w.requests).toHaveLength(1);
    expect(w.requests[0]?.text).toBe('Invented words.');
  } finally {
    c.dispose();
  }
});

test('the actual Claude plugin key supplies canonical mixed proof under the recorded family', async () => {
  const w = world('claude-code');
  w.rows.push(w.row('invented-tail', { owner: 'tail', fate: 'unaccounted' }));
  w.rows.push(w.row('invented-mailbox', { path: 'channel' }));
  w.records.push({
    recordId: 'invented-canonical',
    version: { epoch: 1, seq: 1 },
    kind: 'user',
    at: w.clock.now(),
    sent: { key: 'invented-mailbox', via: 'transcript' },
  });
  const c = w.create();
  try {
    const verdict = await c.proofs({ ferret: w.id, rows: w.rows, inputs: [] });
    expect(verdict?.delivered.get('invented-mailbox')?.evidence.harness).toBe('claude');
  } finally {
    c.dispose();
  }
});

for (const remote of [false, true])
  for (const offset of [-1, 1])
    test(`the complete native row at limit ${offset > 0 ? '+' : ''}${offset} bytes, remote=${remote}, is decided before acceptance`, async () => {
      const w = world();
      if (remote) w.remote();
      const target = SEND_TEXT_MAX_BYTES + offset;
      let row = w.row('invented-size', { message: '', matchText: '' });
      let available = target - Buffer.byteLength(JSON.stringify({ ...row, owner: 'tail' }));
      if (available % 2 !== 0) {
        row = { ...row, sendId: `${row.sendId}-` };
        available -= 1;
      }
      const text = 'x'.repeat(available / 2);
      row = { ...row, message: text, matchText: text };
      expect(Buffer.byteLength(JSON.stringify({ ...row, owner: 'tail' }))).toBe(target);
      const c = w.create();
      try {
        if (offset < 0) {
          expect(await c.offer(w.id, row)).toMatchObject({ disposition: 'sent' });
          expect(w.rows[0]).toMatchObject({ owner: 'tail', message: text, matchText: text });
          expect(w.requests).toHaveLength(1);
        } else {
          if (remote)
            await expect(c.offer(w.id, row)).rejects.toThrow(
              'too long to send to invented-other-host: 513 KB, limit 512 KB',
            );
          else expect(await c.offer(w.id, row)).toBeUndefined();
          expect(w.rows).toEqual([]);
          expect(w.requests).toEqual([]);
          expect(w.resumed).toEqual([]);
        }
      } finally {
        c.dispose();
      }
    });

test('escaped prose is bounded by the encoded Main row, not its much smaller raw byte count', async () => {
  const w = world();
  const text = '\u0000'.repeat(50_000);
  expect(Buffer.byteLength(text)).toBeLessThan(SEND_TEXT_MAX_BYTES);
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-escaped', { message: text, matchText: text }))).toBeUndefined();
    expect(w.rows).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('an older open Mailbox send atomically defers a native offer and makes it passive to the old Tracker', async () => {
  const w = world();
  w.rows.push(w.row('invented-older', { untyped: true }));
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-new'))).toMatchObject({ disposition: 'queued' });
    expect(w.rows[1]).toMatchObject({ owner: 'mailbox', untyped: true });
    const view = await c.trackerRows(w.id, w.rows);
    expect(view[0]?.passive).toBeUndefined();
    expect(view[1]?.passive).toBe(true);
    await flush();
    expect(w.requests).toEqual([]);
    expect(w.resumed).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('restart between Main acceptance and attempt append prepares the exact id once under current admission', async () => {
  const w = world();
  w.rows.push(w.row('invented-missing', { owner: 'tail' }));
  const c = w.create();
  try {
    await c.trackerRows(w.id, w.rows);
    await flush();
    expect(w.requests).toHaveLength(1);
    expect(w.requests[0]?.sendId).toBe('invented-missing');
    c.changed(w.id);
    await flush();
    expect(w.requests).toHaveLength(1);
  } finally {
    c.dispose();
  }
});

test('missing attempt with host down returns the existing local row at its place without a Tail hand', async () => {
  const w = world();
  w.linked(false);
  w.rows.push(w.row('invented-missing', { owner: 'tail' }));
  const c = w.create();
  try {
    await c.trackerRows(w.id, w.rows);
    await flush();
    expect(w.rows[0]).toMatchObject({ sendId: 'invented-missing', owner: 'mailbox' });
    expect(w.resumed).toEqual(['invented-missing']);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a missing attempt on another machine never falls back locally', async () => {
  const w = world();
  w.linked(false);
  w.remote();
  w.rows.push(w.row('invented-missing', { owner: 'tail' }));
  const c = w.create();
  try {
    await c.trackerRows(w.id, w.rows);
    await flush();
    expect(w.rows[0]?.owner).toBe('tail');
    expect(w.resumed).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

for (const unavailable of ['host-down', 'damaged-store'] as const)
  test(`a new remote send stays Tail-owned when ${unavailable}; declining it would enter the old path`, async () => {
    const w = world();
    w.remote();
    if (unavailable === 'host-down') w.linked(false);
    else w.broken();
    const c = w.create();
    try {
      expect(await c.offer(w.id, w.row('invented-remote'))).toMatchObject({ disposition: 'queued' });
      expect(w.rows[0]?.owner).toBe('tail');
      expect(w.requests).toEqual([]);
      expect(w.resumed).toEqual([]);
    } finally {
      c.dispose();
    }
  });

test('an older Mailbox row holds a new remote Tail send without assigning it to the old path', async () => {
  const w = world();
  w.remote();
  w.rows.push(w.row('invented-older', { owner: 'mailbox', untyped: true }));
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-remote'))).toMatchObject({ disposition: 'queued' });
    expect(w.rows[1]).toMatchObject({ owner: 'tail', sendId: 'invented-remote' });
    expect(w.requests).toEqual([]);
    expect(w.resumed).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a remote zero-byte refusal closes its projection with a retryable failure and never resumes the local pane', async () => {
  const w = world();
  w.remote();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-remote', { senderKind: 'agent', from: 'invented-sender' }));
    w.port.settle(w.requests[0]!, { result: 'refused', reason: 'invented proven zero-byte refusal' });
    await flush();
    expect(w.rows[0]).toMatchObject({ owner: 'tail', fate: 'timed_out', retryable: true });
    expect(w.rows[0]?.evidence).toBeUndefined();
    expect(w.notices).toEqual(['invented-remote']);
    expect(await w.store.pendingProjections()).toEqual([]);
    c.changed(w.id);
    await flush();
    expect(w.notices).toHaveLength(1);
    expect(w.requests).toHaveLength(1);
    expect(w.resumed).toEqual([]);
    expect((await c.admitRetry(w.id, 'invented-remote')).sendId).toBe('invented-remote');
  } finally {
    c.dispose();
  }
});

test('a damaged store does not infer absence or disable ordinary acceptance, and defers behind its unknown Tail row', async () => {
  const w = world();
  w.broken();
  w.rows.push(w.row('invented-old', { owner: 'tail' }));
  const c = w.create();
  try {
    expect(await c.offer(w.id, w.row('invented-new'))).toBeUndefined();
    const accepted = await c.acceptMailbox(w.id, w.row('invented-new'));
    expect(accepted.record).toMatchObject({ owner: 'mailbox', untyped: true });
    expect(await c.afterMailboxAccept(w.id, accepted.record)).toMatchObject({ disposition: 'queued' });
    const view = await c.trackerRows(w.id, w.rows);
    await flush();
    expect(view.every(row => row.passive === true)).toBe(true);
    expect(w.resumed).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('absent process identity leaves the admitted send prepared without falling back or executing bytes', async () => {
  const w = world();
  w.noIdentity();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-send'));
    await flush();
    expect((await w.store.get('invented-send'))?.attempts.at(-1)?.phase).toBe('prepared');
    expect(w.resumed).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('the complete launch admission is bounded even when opening the harness never answers', async () => {
  const w = world();
  w.hangHarness();
  const c = w.create();
  try {
    const offered = c.offer(w.id, w.row('invented-send'));
    await flush();
    await w.clock.advance(1000);
    expect(await offered).toBeUndefined();
    expect(w.rows).toEqual([]);
    expect(w.requests).toEqual([]);
  } finally {
    c.dispose();
  }
});

test('a hung process observation leaves the admitted row prepared after one second and hands nothing', async () => {
  const w = world();
  w.hangProcess();
  const c = w.create();
  try {
    const offered = c.offer(w.id, w.row('invented-send'));
    await flush();
    await w.clock.advance(1000);
    await offered;
    expect((await w.store.get('invented-send'))?.attempts.at(-1)?.phase).toBe('prepared');
    expect(w.requests).toEqual([]);
    expect(w.resumed).toEqual([]);
  } finally {
    c.dispose();
  }
});

for (const remote of [false, true])
  test(`a prepared send after fifteen seconds of host loss returns locally only, remote=${remote}`, async () => {
    const w = world();
    if (remote) w.remote();
    w.noIdentity();
    const c = w.create();
    try {
      await c.offer(w.id, w.row('invented-held-first'));
      await c.offer(w.id, w.row('invented-held-second'));
      w.linked(false);
      c.changed(w.id);
      await w.clock.advance(0);
      await flush();
      await w.clock.advance(14999);
      await flush();
      expect(w.rows.map(row => row.owner)).toEqual(['tail', 'tail']);
      expect(w.resumed).toEqual([]);
      await w.clock.advance(1001);
      await flush();
      if (remote) {
        expect(w.rows.map(row => row.owner)).toEqual(['tail', 'tail']);
        expect(w.resumed).toEqual([]);
      } else {
        expect(w.rows.map(row => row.owner)).toEqual(['mailbox', 'mailbox']);
        expect(w.resumed).toEqual(['invented-held-first', 'invented-held-second']);
      }
      expect(w.requests).toEqual([]);
    } finally {
      c.dispose();
    }
  });

test('host-down transfer waits for an older unanswered hand; uncertainty releases it without repeating that hand', async () => {
  const w = world();
  const c = w.create();
  try {
    await c.offer(w.id, w.row('invented-handed'));
    w.noIdentity();
    await c.offer(w.id, w.row('invented-prepared'));
    w.linked(false);
    c.changed(w.id);
    await w.clock.advance(0);
    await flush();
    await w.clock.advance(16000);
    await flush();
    expect(w.rows.map(row => row.owner)).toEqual(['tail', 'tail']);
    expect(w.resumed).toEqual([]);
    w.port.settle(w.requests[0]!, { result: 'unknown', reason: 'Invented lost answer.' });
    await flush();
    await w.clock.advance(1000);
    await flush();
    expect(w.rows[0]?.owner).toBe('tail');
    expect(w.rows[1]?.owner).toBe('mailbox');
    expect(w.resumed).toEqual(['invented-prepared']);
    expect(w.requests).toHaveLength(1);
  } finally {
    c.dispose();
  }
});

test('a closed followed window replaced on resume is reacquired before the next hand', async () => {
  const w = world();
  const c = w.create();
  const receipt = (key: string, seq: number) => ({
    recordId: 'record-' + key,
    version: { epoch: 1, seq },
    kind: 'user' as const,
    sent: { key, via: 'transcript' as const },
  });
  try {
    await c.offer(w.id, w.row('invented-before-view'));
    w.port.settle(w.requests[0]!, { result: 'acked', key: 'invented-before-key' });
    w.receipt(receipt('invented-before-key', 1));
    await flush();
    await w.clock.advance(0);
    await flush();
    expect(w.rows[0]?.fate).toBe('delivered');
    w.replaceView();
    await c.offer(w.id, w.row('invented-after-view'));
    w.port.settle(w.requests[1]!, { result: 'acked', key: 'invented-after-key' });
    w.receipt(receipt('invented-after-key', 2));
    await flush();
    await w.clock.advance(0);
    await flush();
    expect(w.rows[1]?.fate).toBe('delivered');
    expect(w.requests).toHaveLength(2);
  } finally {
    c.dispose();
  }
});

test('native reservations fingerprint the masked actual outbound prose and carry, never a stale Main pointer', async () => {
  const w = world();
  const c = w.create({ mask: async text => text.replaceAll('invented-secret', '[masked]') });
  try {
    await c.offer(
      w.id,
      w.row('invented-mask', {
        message: 'invented-secret',
        passiveBlock: ' Invented carried block.',
        matchText: 'Invented stale pointer.',
      }),
    );
    expect(w.requests[0]?.text).toBe('invented-secret Invented carried block.');
    expect((await w.store.get('invented-mask'))?.words).toBe(wordKey('[masked] Invented carried block.'));
  } finally {
    c.dispose();
  }
});

test('a hung masking read keeps the committed owner queued, without an attempt or physical hand', async () => {
  const w = world();
  const c = w.create({ mask: async () => await new Promise<string>(() => {}) });
  try {
    const offered = c.offer(w.id, w.row('invented-mask-held'));
    await flush();
    await w.clock.advance(1000);
    expect(await offered).toMatchObject({ disposition: 'queued' });
    expect(w.rows[0]?.owner).toBe('tail');
    expect(await w.store.get('invented-mask-held')).toBeUndefined();
    expect(w.requests).toEqual([]);
    expect(w.warns.length).toBeGreaterThan(0);
  } finally {
    c.dispose();
  }
});
