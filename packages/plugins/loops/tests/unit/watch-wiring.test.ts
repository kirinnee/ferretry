import { describe, expect, test } from 'bun:test';
import type { ChildHandle, KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { emptyStats, type WatchDecisionApi } from '../../contract/index.ts';
import { specDigest } from '../../daemon/lib/watch/approval.ts';
import { WatchStore } from '../../daemon/lib/watch/store.ts';
import { buildWatches } from '../../daemon/lib/watch/wiring.ts';
import { memoryDb } from '../support/memory-db.ts';
import { folderRoot } from '../support/watch-probe-rig.ts';
import { spec, virtualClock } from '../support/watch-rig.ts';

const stream = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

const probeChild = (text: string): ChildHandle => ({
  pid: 1,
  stdout: stream(text),
  stderr: stream(''),
  write: () => undefined,
  kill: () => undefined,
  exited: Promise.resolve(0),
  pipes: [],
  closePipes: () => undefined,
});

const spawn: SpawnPort = {
  run: async () => {
    throw new Error('not used');
  },
  runBytes: async () => {
    throw new Error('not used');
  },
  start: () => probeChild('ERROR boom'),
};

type Sent = { lead: string; label: unknown; message: string; sendId: string };

async function wired(
  conversation: (sent: Sent[]) => unknown,
  options: {
    decisions?: WatchDecisionApi;
    spawn?: SpawnPort;
    watch?: Record<string, unknown>;
    board?: unknown;
    asks?: unknown;
    ferrets?: unknown;
  } = {},
) {
  const time = virtualClock();
  const db = memoryDb(() => time.clock.nowMs());
  const warnings: { message: string; detail: unknown }[] = [];
  const jobs: { id: string; schedule: unknown; run: () => Promise<void> }[] = [];
  const stops: (() => unknown)[] = [];
  const kernel = {
    config: { file: () => undefined },
    log: { warn: (message: string, detail: unknown) => warnings.push({ message, detail }) },
    spawn: options.spawn ?? spawn,
    clock: time.clock,
    identity: { daemonId: 'fy_daemon_here' },
    roots: { root: () => folderRoot('/w') },
    jobs: { add: (job: (typeof jobs)[number]) => jobs.push(job) },
    lifecycle: { onStop: (fn: () => unknown) => stops.push(fn) },
  } as unknown as KernelPorts;
  const sent: Sent[] = [];
  const started: string[] = [];
  const api = conversation(sent);
  const watches = buildWatches({
    kernel,
    db,
    ferrets: (options.ferrets ?? {
      get: async () => ({}) as never,
      resolve: async () => ({ kind: 'unknown' }),
    }) as never,
    conversation: () => api as never,
    placement: () => undefined,
    runtimes: () => undefined,
    pulls: () => undefined,
    started: task => void started.push(task),
    changed: () => undefined,
    decisions: () => options.decisions,
    board: () => options.board as never,
    asks: () => options.asks as never,
  });
  const watch = spec({ everySec: 3600, ...options.watch });
  await new WatchStore(db).start('owner', 'start-F1', {
    task: 'F1',
    spec: watch,
    stats: emptyStats(time.clock.now()),
    lead: 'fy-lead' as FerretId,
    creator: 'owner',
    approvedDigest: specDigest(watch),
    approvedBy: 'owner',
    startedAt: time.clock.nowMs(),
  });
  return { watches, db, jobs, stops, warnings, sent, time, started, watch };
}

const unsent = (db: { rows: <Row>(sql: string) => readonly Row[] }) =>
  db.rows<{ n: number }>('SELECT count(*) AS n FROM unsent_wakes')[0]?.n;

describe('the watch wiring answers each timer question from the kernel ports', () => {
  test('it names the tasks whose watch is active, for the topic that hangs on them', async () => {
    const w = await wired(() => undefined);
    expect(await w.watches.active()).toEqual(['F1']);
  });

  test('it registers one 15 s job and one stop hook, and the job runs the timer: a matching check wakes the lead', async () => {
    const w = await wired(sent => ({
      send: async (lead: string, _from: unknown, input: { message: string; sendId: string; label: string }) => {
        sent.push({ lead, label: input.label, message: input.message, sendId: input.sendId });
        return ok({});
      },
    }));
    expect(w.jobs.map(job => job.id)).toEqual(['loops-watch']);
    expect(w.stops).toHaveLength(1);
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]?.lead).toBe('fy-lead');
    expect(w.sent[0]?.label).toBe('action');
    expect(w.sent[0]?.sendId).toMatch(/^watch:F1:/u);
    expect(unsent(w.db)).toBe(0);
    await w.stops[0]!();
  });

  test('a conversation that refuses the wake is logged with its code and the wake is kept for a retry', async () => {
    const w = await wired(() => ({ send: async () => err({ code: 'no-such-ferret' }) }));
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.warnings).toEqual([{ message: 'loops: a watch wake was refused', detail: { code: 'no-such-ferret' } }]);
    expect(unsent(w.db)).toBe(1);
  });

  test('no conversation plugin means no send at all: the wake is kept, nothing throws', async () => {
    const w = await wired(() => undefined);
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(unsent(w.db)).toBe(1);
    expect(w.warnings).toEqual([]);
  });

  test('new findings wait while the last wake is queued, typing or being worked on, then reach an idle lead', async () => {
    let queued: 'queued' | 'typing' | undefined = 'queued';
    let state = 'idle';
    let probe = 0;
    const w = await wired(
      sent => ({
        send: async (lead: string, _from: unknown, input: { message: string; sendId: string; label: string }) => {
          sent.push({ lead, label: input.label, message: input.message, sendId: input.sendId });
          return ok({});
        },
        queue: async () => ({ messages: queued === undefined ? [] : [{ id: sent[0]?.sendId, state: queued }] }),
      }),
      {
        watch: { everySec: 60, rules: [{ kind: 'changed' }] },
        ferrets: { get: async () => ({ state }) },
        spawn: { ...spawn, start: () => probeChild(`ERROR finding ${String(++probe)}`) },
      },
    );
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(0);
    w.time.advance(60_000);
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(1);
    for (const next of ['queued', 'typing', 'working'] as const) {
      queued = next === 'working' ? undefined : next;
      state = next === 'working' ? 'working' : 'idle';
      w.time.advance(60_000);
      await w.jobs[0]!.run();
      await w.watches.timer.settled();
      expect(w.sent).toHaveLength(1);
    }
    expect(unsent(w.db)).toBeGreaterThan(0);
    state = 'idle';
    w.time.advance(1);
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(2);
    expect(unsent(w.db)).toBe(0);
  });
});

describe('the watch wiring hands the Warden’s decision port to the filters (E13)', () => {
  const accepting = (sent: Sent[]) => ({
    send: async (lead: string, _from: unknown, input: { message: string; sendId: string; label: string }) => {
      sent.push({ lead, label: input.label, message: input.message, sendId: input.sendId });
      return ok({});
    },
  });
  const doubting = { rules: [], decisionApi: true };

  test('a confident quiet answer from the port settles a doubt: nobody is woken', async () => {
    const asked: string[] = [];
    const decisions: WatchDecisionApi = {
      decide: async () => {
        asked.push('decide');
        return { verdict: 'quiet', confidence: 0.95 };
      },
      decideCheap: async () => null,
    };
    const w = await wired(accepting, { decisions, watch: doubting });
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(asked).toEqual(['decide']);
    expect(w.sent).toEqual([]);
  });

  test('a check a person said yes to has a name of this Ferretry and of its lead, for a start in it', async () => {
    const ran: unknown[] = [];
    const noting: SpawnPort = {
      ...spawn,
      start: (_program, _args, options) => {
        ran.push(options?.env);
        return probeChild('ERROR boom');
      },
    };
    const w = await wired(accepting, { spawn: noting, watch: doubting });
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(ran).toEqual([{ FY_TERMINAL: 'fy_daemon_here/fy-lead/command' }]);
  });

  test('with the Warden off the same doubt wakes the lead', async () => {
    const w = await wired(accepting, { watch: doubting });
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(1);
  });

  test('a port that throws is said once and the doubt wakes the lead', async () => {
    const decisions: WatchDecisionApi = {
      decide: async () => {
        throw new Error('down');
      },
      decideCheap: async () => null,
    };
    const w = await wired(accepting, { decisions, watch: doubting });
    await w.jobs[0]!.run();
    await w.watches.timer.settled();
    expect(w.sent).toHaveLength(1);
    expect(w.warnings.map(warning => warning.message)).toEqual(['loops: a watch filter could not be asked']);
  });
});

describe('the watch wiring tells the board how a window ended (E14)', () => {
  test('a window that passes quiet tells the board once through the timer job, then the lead, with the board words', async () => {
    const told: unknown[] = [];
    const board = {
      work: {
        windowEnded: async (task: string, end: unknown) => {
          told.push([task, end]);
          return {
            ok: true,
            value: { watch: 'kept', proof: 'none', reason: 'It proves &F9 (next: fy task stage F9 done).' },
          };
        },
      },
    };
    const accepting = (sent: Sent[]) => ({
      send: async (lead: string, _from: unknown, input: { message: string; sendId: string; label: string }) => {
        sent.push({ lead, label: input.label, message: input.message, sendId: input.sendId });
        return ok({});
      },
    });
    const w = await wired(accepting, {
      board,
      watch: {
        everySec: 60,
        window: { until: new Date(Date.UTC(2027, 0, 1, 17, 3)).toISOString() },
        rules: [{ kind: 'contains', text: 'NEVER' }],
      },
    });
    for (let step = 0; step < 4; step += 1) {
      await w.jobs[0]!.run();
      await w.watches.timer.settled();
      w.time.advance(60_000);
    }
    await w.jobs[0]!.run();
    expect(told).toEqual([['F1', { state: 'passed-quiet', canProve: true, checks: 3, expected: 3 }]]);
    expect(w.sent.map(each => each.message)).toEqual([
      'Watch F1: the window passed quiet (3 of 3 expected checks). It proves &F9 (next: fy task stage F9 done).',
    ]);
    expect(w.sent[0]?.sendId).toBe('watch-end:F1:1');
  });
});

describe('who may start a watch on a task: the ferret it wakes, or one above the holder of the task', () => {
  const asker = {
    caller: { kind: 'ferret', ferret: 'fy-lead' },
    governance: { governed: true, decide: () => ({ allowed: false, refusal: 'no' }) },
  } as never;
  const lineage = {
    // fy-grandchild was started by fy-child, which was started by fy-lead.
    get: async (id: string) => ({
      parent: ({ 'fy-grandchild': 'fy-child', 'fy-child': 'fy-lead' } as Record<string, string>)[id],
    }),
    resolve: async () => ({ kind: 'ferret', id: 'fy-lead' }),
  };
  const card = (owner: string) => async () => ({ owner, assignee: null, dropped: null, history: [] }) as never;

  test('a task of a ferret two below it is its own: the start goes through', async () => {
    const w = await wired(() => undefined, { ferrets: lineage, board: { card: card('fy-grandchild') } });
    const row = await w.watches.service.start(asker, 'q-below', 'F2', { spec: spec({ wake: 'fy-lead' }) });
    expect(row.task).toBe('F2');
  });

  test('a lead may start a watch that wakes a grandchild on that grandchild’s task', async () => {
    const w = await wired(() => undefined, {
      ferrets: { ...lineage, resolve: async () => ({ kind: 'ferret', id: 'fy-grandchild' }) },
      board: { card: card('fy-grandchild') },
    });
    const row = await w.watches.service.start(asker, 'q-wake-grandchild', 'F2', {
      spec: spec({ wake: 'fy-grandchild' }),
    });
    expect(row.task).toBe('F2');
    expect(await w.watches.active()).toContain('F2');
  });

  test('a lead is refused a task that is not one of its project or of a ferret below it, in a sentence', async () => {
    const w = await wired(() => undefined, { ferrets: lineage, board: { card: card('fy-stranger') } });
    await expect(
      w.watches.service.start(asker, 'q-stranger', 'F2', { spec: spec({ wake: 'fy-lead' }) }),
    ).rejects.toThrow('is not a task of your project');
  });

  test('a helper is refused a task of a ferret that is not below it, and told to ask its lead', async () => {
    const helper = {
      caller: { kind: 'ferret', ferret: 'fy-child' },
      governance: { governed: true, decide: () => ({ allowed: false, refusal: 'no' }) },
    } as never;
    const w = await wired(() => undefined, {
      ferrets: { ...lineage, resolve: async () => ({ kind: 'ferret', id: 'fy-child' }) },
      board: { card: card('fy-stranger') },
    });
    await expect(
      w.watches.service.start(helper, 'q-helper', 'F2', { spec: spec({ wake: 'fy-child' }) }),
    ).rejects.toThrow('ask your lead to start a watch on it');
    expect(await w.watches.active()).not.toContain('F2');
  });
});
