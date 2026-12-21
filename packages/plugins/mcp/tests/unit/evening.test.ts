import { describe, expect, it } from 'bun:test';
import type { RaiseInput, RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { EveningStateSchema, type EveningState, type OvernightCredential } from '../../contract/evening.ts';
import { EveningSignIns, type EveningPorts } from '../../daemon/lib/evening.ts';

const credential = (id: string, expiresAt?: string, renewable = false): OvernightCredential => ({
  id,
  name: id,
  expiresAt,
  renewable,
});
function world(at = '2026-12-18T05:00:00Z', zone: string | undefined = 'America/Los_Angeles') {
  let state: EveningState = { format: 1, nights: [] };
  const w = {
    now: Date.parse(at),
    zone: zone as string | undefined,
    credentials: [credential('aws · work', '2026-12-18T10:10:00Z')],
    tools: [] as OvernightCredential[],
    scans: 0,
    writes: 0,
    failWrite: 0,
    failRaise: false,
    asks: [] as { input: RaiseInput; meta: RaiseMeta }[],
    state: () => state,
    seed: (value: EveningState) => {
      state = value;
    },
    build: (withTools = true, asks?: EveningPorts['asks']) =>
      new EveningSignIns({
        nowMs: () => w.now,
        timeZone: async () => w.zone,
        credentials: async () => {
          w.scans += 1;
          return w.credentials;
        },
        ...(withTools ? { tools: async () => w.tools } : {}),
        read: async () => state,
        write: async value => {
          w.writes += 1;
          if (w.writes === w.failWrite) throw new Error('disk unavailable');
          state = EveningStateSchema.parse(value);
        },
        asks: asks ?? {
          raise: async (input, meta) => {
            w.asks.push({ input, meta });
            if (w.failRaise) throw new Error('asks unavailable');
            return AskIdSchema.parse('A1');
          },
        },
      }),
  };
  return w;
}

describe('the evening overnight sign-in job', () => {
  it.each([false, true])(
    'waits for first tool results before freezing an empty or MCP-only night (%s)',
    async withMcp => {
      const w = world();
      if (!withMcp) w.credentials = [];
      w.tools = [{ id: 'tool', name: 'tool', renewable: false, pending: true }];
      const job = w.build();
      await job.tick();
      expect(w.state().nights).toEqual([]);
      expect(w.asks).toEqual([]);
      w.now += 60_000;
      w.tools = [{ id: 'tool', name: 'tool', renewable: false, unreadable: true }];
      await job.tick();
      expect(w.asks).toHaveLength(1);
      expect(w.state().nights[0]?.rows.map(row => row.id)).toContain('tool');
    },
  );

  it('freezes at the two-minute cutoff even if a tool never settles', async () => {
    const w = world();
    w.tools = [{ id: 'tool', name: 'tool', renewable: false, pending: true }];
    const job = w.build();
    await job.tick();
    w.now += 120_000;
    await job.tick();
    expect(w.asks).toHaveLength(1);
    expect(w.state().nights[0]?.rows.map(row => row.id)).toEqual(['aws · work']);
    await job.tick();
    expect(w.asks).toHaveLength(1);
  });
  it('asks once at 21:00, with one metadata row per unrenewable credential and next-morning cutoff', async () => {
    const w = world();
    w.credentials.push(
      credential('self-renews', '2026-12-18T10:00:00Z', true),
      credential('unknown'),
      credential('invalid', 'not-an-instant'),
      credential('at-nine', '2026-12-18T17:00:00Z'),
      credential('later', '2026-12-18T18:00:00Z'),
      credential('expired', '2026-12-18T04:00:00Z'),
    );
    w.tools.push(credential('tool', '2026-12-18T16:59:59Z'));
    const job = w.build();
    await job.tick();
    expect(w.asks).toHaveLength(1);
    const ask = w.asks[0]!;
    expect(ask.input.title).toBe('Sign in before bed: expired ends 8:00 PM (+2)');
    expect(ask.meta).toEqual({ requestId: 'mcp.evening:2026-12-17', raiseKey: 'mcp.evening:2026-12-17' });
    expect(JSON.parse(ask.input.context!)).toMatchObject({
      day: '2026-12-17',
      timeZone: w.zone,
      rows: [{ id: 'expired' }, { id: 'aws · work', ends: '2:10 AM' }, { id: 'tool' }],
    });
    expect(JSON.stringify(ask)).not.toContain('accessToken');
    await job.tick();
    expect(w.scans).toBe(1);
    expect(w.asks).toHaveLength(1);
  });

  it('lists a tool whose time left could not be read, self-maintaining or not, with the last good time when there is one', async () => {
    const w = world();
    w.credentials = [];
    w.tools.push(
      { id: 'p/argo/ci', name: 'argo · ci', renewable: false, unreadable: true, kind: 'tool' },
      {
        id: 'p/aws/work',
        name: 'aws · work',
        expiresAt: '2026-12-19T10:00:00Z',
        renewable: false,
        unreadable: true,
        kind: 'tool',
      },
      { id: 'p/gh/me', name: 'gh · me', expiresAt: '2026-12-18T10:10:00Z', renewable: false, kind: 'tool' },
    );
    await w.build().tick();
    expect(w.asks[0]?.input.title).toBe('Sign in before bed: gh · me ends 2:10 AM (+2)');
    expect(JSON.parse(w.asks[0]!.input.context!).rows).toEqual([
      { id: 'p/gh/me', name: 'gh · me', kind: 'tool', expiresAt: '2026-12-18T10:10:00.000Z', ends: '2:10 AM' },
      {
        id: 'p/aws/work',
        name: 'aws · work',
        kind: 'tool',
        unreadable: true,
        expiresAt: '2026-12-19T10:00:00.000Z',
        ends: '2:00 AM',
      },
      { id: 'p/argo/ci', name: 'argo · ci', kind: 'tool', unreadable: true },
    ]);
  });

  it('names a night of only unreadable checks in words, with no invented time', async () => {
    const w = world();
    w.credentials = [];
    w.tools.push({ id: 'p/argo/ci', name: 'argo · ci', renewable: true, unreadable: true, kind: 'tool' });
    await w.build().tick();
    expect(w.asks[0]?.input.title).toBe('Sign in before bed: argo · ci: could not read time left');
  });

  it.each(['2026-12-18T04:59:59Z', '2026-12-18T06:00:00Z', '2026-12-18T17:00:00Z'])(
    'does not scan outside 21:00–22:00 (%s)',
    async at => {
      const w = world(at);
      await w.build().tick();
      expect(w.scans).toBe(0);
      expect(w.writes).toBe(0);
    },
  );

  it('does nothing without the owner time-zone source', async () => {
    const w = world();
    w.zone = undefined;
    await w.build().tick();
    expect(w.scans).toBe(0);
  });

  it('records an empty night without an ask, including when the W4 seam is absent', async () => {
    const w = world();
    w.credentials = [];
    await w.build(false).tick();
    expect(w.asks).toHaveLength(0);
    expect(w.state().nights[0]).toMatchObject({ sent: true, rows: [] });
    await w.build().tick();
    expect(w.scans).toBe(1);
  });

  it.each(['answered', 'snoozed', 'ignored'])(
    'does not raise again after %s, even after a daemon restart',
    async status => {
      const w = world();
      const store = new StubAsksV2Store();
      const asks = store.view('mcp');
      await w.build(true, asks).tick();
      const raised = await asks.find({ in: 'machine' });
      const id = raised.rows[0]!.id;
      if (status === 'answered') await store.view('host').answer(id, { effect: 'done' }, { requestId: 'owner-done' });
      if (status === 'snoozed')
        await store
          .view('host')
          .snooze(id, { until: '2026-12-19T00:00:00.000Z' as never }, { requestId: 'owner-snooze' });
      w.now += 50 * 60_000;
      await w.build(true, asks).tick();
      expect((await asks.find({ in: 'machine', state: ['open', 'answered'] })).rows).toHaveLength(1);
      expect(w.scans).toBe(1);
    },
  );

  it('moves the window with a zone change mid-evening without duplicating the same calendar night', async () => {
    const w = world('2026-12-18T04:30:00Z', 'America/Los_Angeles');
    const job = w.build();
    await job.tick();
    expect(w.asks).toHaveLength(0);
    w.zone = 'America/Denver';
    await job.tick();
    expect(w.asks).toHaveLength(1);
    w.now += 60 * 60_000;
    w.zone = 'America/Los_Angeles';
    await job.tick();
    expect(w.asks).toHaveLength(1);
    expect(w.scans).toBe(1);
    w.now = Date.parse('2026-12-19T05:00:00Z');
    await job.tick();
    expect(w.asks).toHaveLength(2);
  });

  it.each([
    ['2026-03-08T05:00:00Z', '2026-03-08T16:00:00Z'],
    ['2026-11-01T04:00:00Z', '2026-11-01T17:00:00Z'],
    ['2026-01-01T05:00:00Z', '2026-01-01T17:00:00Z'],
  ])('uses calendar 09:00 across DST and year rollover (%s)', async (at, cutoff) => {
    const w = world(at);
    w.credentials = [credential('before', new Date(Date.parse(cutoff) - 1).toISOString()), credential('at', cutoff)];
    await w.build().tick();
    expect(w.state().nights[0]?.rows.map(row => row.id)).toEqual(['before']);
  });

  it('retries the same immutable snapshot after raise failure, even when the credentials and zone change', async () => {
    const w = world();
    w.failRaise = true;
    await expect(w.build().tick()).rejects.toThrow('asks unavailable');
    expect(w.state().nights[0]?.sent).toBe(false);
    w.credentials = [];
    w.zone = 'America/Vancouver';
    w.failRaise = false;
    await w.build().tick();
    expect(w.asks[1]).toEqual(w.asks[0]);
    expect(w.scans).toBe(1);
  });

  it('never raises before persisting; retries use the same key and payload after a post-raise write failure', async () => {
    const w = world();
    w.failWrite = 1;
    await expect(w.build().tick()).rejects.toThrow('disk unavailable');
    expect(w.asks).toHaveLength(0);
    w.failWrite = 3;
    await expect(w.build().tick()).rejects.toThrow('disk unavailable');
    await w.build().tick();
    expect(w.asks).toHaveLength(2);
    expect(w.asks[1]).toEqual(w.asks[0]);
    expect(w.state().nights[0]?.sent).toBe(true);
  });

  it('bounds the persisted history and orders identical expiries by id', async () => {
    const w = world();
    w.seed({
      format: 1,
      nights: Array.from({ length: 32 }, (_, i) => ({
        day: `2026-10-${String((i % 31) + 1).padStart(2, '0')}`,
        timeZone: 'UTC',
        rows: [],
        sent: true,
      })),
    });
    w.credentials = [credential('b', '2026-12-18T10:00:00Z'), credential('a', '2026-12-18T10:00:00Z')];
    await w.build().tick();
    expect(w.state().nights).toHaveLength(32);
    expect(
      w
        .state()
        .nights.at(-1)
        ?.rows.map(row => row.id),
    ).toEqual(['a', 'b']);
  });
});
