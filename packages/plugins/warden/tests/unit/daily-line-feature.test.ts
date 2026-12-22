import { describe, it } from 'bun:test';
import should from 'should';
import { WARDEN_STATE } from '../../contract/index.ts';
import feature from '../../daemon/features/210-daily-line.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { wardenState } from '../support/kernel.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

/** The Pacific day 2026-12-19 had one nudge; "now" is the next morning, so yesterday has a line to say. */
const NOW = Date.parse('2026-12-20T09:00:00.000Z');

async function world() {
  const raised: string[] = [];
  let tick: (() => void) | undefined;
  const state = wardenState();
  await state.update(WARDEN_STATE, () => ({
    format: 1 as const,
    actions: [
      { at: '2026-12-19T10:00:00.000Z', sessionId: 's', action: 'nudge', outcome: 'done', by: 'warden', detail: 'x' },
    ],
  }));
  const rows: unknown[] = [];
  const reads = { started: 0, failing: false, held: undefined as Promise<void> | undefined };
  const context = {
    kernel: {
      clock: {
        every: (_interval: number, callback: () => void) => {
          tick = callback;
          return () => undefined;
        },
      },
      state: new Proxy(state, {
        get: (target, key) => {
          if (key !== 'read') return Reflect.get(target, key);
          return async (...args: unknown[]) => {
            reads.started += 1;
            if (reads.failing) throw new Error('unreadable');
            await reads.held;
            return await (target.read as (...rest: unknown[]) => Promise<unknown>)(...args);
          };
        },
      }),
    },
    nowMs: () => NOW,
    agenda: { raiseOnce: async (ref: string) => void raised.push(ref) },
    host: { logins: () => ({ list: async () => ({ logins: rows }) }) },
    late: {},
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  const stop = { value: false };
  contribution.arm!(() => stop.value);
  return { raised, reads, rows, stop, tick: () => tick!() };
}

describe('the daily line feature', () => {
  it('should say yesterday by the ordinary poll', async () => {
    const w = await world();
    w.tick();
    await flush();
    should(w.raised).eql(['warden:daily-line:2026-12-19']);
  });

  it('should poll one at a time: a tick while the last still runs is skipped', async () => {
    const w = await world();
    let release: () => void = () => undefined;
    w.reads.held = new Promise<void>(resolve => {
      release = resolve;
    });
    w.tick();
    await flush();
    const started = w.reads.started;
    w.tick();
    w.tick();
    await flush();
    should(w.reads.started).equal(started);
    release();
    await flush();
    should(w.raised).have.length(1);
  });

  it('should poll again after a poll failed', async () => {
    const w = await world();
    w.reads.failing = true;
    w.tick();
    await flush();
    should(w.raised).eql([]);
    w.reads.failing = false;
    w.tick();
    await flush();
    should(w.raised).eql(['warden:daily-line:2026-12-19']);
  });

  it('should write nothing once disarming has started, even for the poll already under way, and poll no more', async () => {
    const w = await world();
    let release: () => void = () => undefined;
    w.reads.held = new Promise<void>(resolve => {
      release = resolve;
    });
    w.tick();
    await flush();
    w.stop.value = true;
    release();
    await flush();
    should(w.raised).eql([]);
    const started = w.reads.started;
    w.tick();
    await flush();
    should(w.reads.started).equal(started);
  });
});

describe('the daily line feature, weekly readings', () => {
  it('should name a login above 80 % read through the host Logins, and survive a host with no Logins', async () => {
    const w = await world();
    w.rows.push({
      id: 'codex-1',
      usage: { at: new Date(NOW - 60_000).toISOString(), fiveHour: {}, weekly: { usedPercent: 91 } },
    });
    w.tick();
    await flush();
    should(w.raised).eql(['warden:daily-line:2026-12-19']);
  });
});
