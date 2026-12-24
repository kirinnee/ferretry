/**
 * ONE world for the start line of a loop's run: core/ferrets' real service, start line and line tick, joined to Loops' REAL money
 * service as the door (`loop.start`), with a clock that moves in looks and timers that really fire. Only the outside is a stand-in
 * (the runner of terminals, Usage's readings, the Board's facts). Nobody else joins these two in one test.
 *
 * Time: one look of the line is 5 s; Loops' own money look is every third one (15 s), as the jobs run.
 */
import type { FerretId, FerretRecord, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import type { MachineHold } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { AGENT_ORIGIN, FerretLoopRunFiles, type StartRequest } from '../../../../core/ferrets/contract/index.ts';
import { ferretId, T0 } from '../../../../core/ferrets/contract/testing/index.ts';
import { loopStampStore } from '../../../../core/ferrets/daemon/lib/ferrets/loop-stamp.ts';
import { StartLine } from '../../../../core/ferrets/daemon/lib/ferrets/start-line.ts';
import {
  cancelledNotice,
  type LeadState,
  StartQueueTick,
} from '../../../../core/ferrets/daemon/lib/ferrets/start-queue-tick.ts';
import type { QueuedStart } from '../../../../core/ferrets/contract/state/start-queue.state.ts';
import { additivesFixture } from '../../../../core/ferrets/tests/unit/daemon/ferrets/additives-fixture.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from './money-world.ts';

export const LOOK_MS = 5_000;
const HELD: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };
export const ASK: StartRequest = { folder: '/work', by: 'ferret', prompt: 'do it', parent: ferretId('fern') };

const priced = (usd: number, at: number): SessionSpend => ({
  status: 'read',
  readAtMs: at,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

export interface LineWorldOptions {
  /** The project's money a day (the tightest limit of the run); the defaults when absent. */
  readonly projectDayUsd?: number;
}

export async function lineWorld(options: LineWorldOptions = {}) {
  const w = await moneyWorld();
  const f = additivesFixture({ state: 'working' });
  const run = { task: w.run.task, generation: w.run.generation, home: 'invented-home' };
  const disk = new MemoryStateFolder();
  const stamps = disk.port([FerretLoopRunFiles]);
  f.ports.loopStamp = loopStampStore(stamps, run.home);
  f.ports.stateHomeHolding = async () => undefined;
  f.ports.session = { firstTurnClaim: async () => 'unclaimed' } as never;
  const clock = w.r.fakes;
  f.ports.now = () => new Date(clock.now).toISOString() as never;

  // Timers that REALLY fire: the door's 5 s deadline in Ferrets and Loops' own `after` both land here.
  const timers: { at: number; fire: () => void; live: boolean }[] = [];
  const after = (ms: number, fire: () => void): (() => void) => {
    const timer = { at: clock.now + ms, fire, live: true };
    timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  f.ports.after = after;

  let next = 0;
  f.ports.newId = () => ferretId(`kid${String(++next)}`);
  f.ports.newName = () => `kid${String(next)}`;
  f.ports.decide = async () => ({ allow: true });
  const machine: { now: MachineHold | undefined } = { now: HELD };
  f.ports.machineHold = () => machine.now;

  // Loops' REAL money service is the door; its ferrets are the real service.
  const spends = w.spends;
  const money = new MoneyService({
    ...w.deps,
    limits: () =>
      effectiveLimits(
        { budget: {}, stop: {} },
        {
          ...DEFAULT_PROJECT_LOOP_SETTINGS,
          ...(options.projectDayUsd === undefined ? {} : { usdPerDay: options.projectDayUsd }),
        },
        DEFAULT_MACHINE_LOOP_CEILING,
      ),
    ferrets: f.api as FerretsApi,
    after,
    nowMs: () => clock.now,
  });
  f.ports.loopStart = () => ({ admit: async input => await money.admit(input) });

  const files = new Map<string, QueuedStart>();
  const shown = new Map<string, string>();
  const told: { lead: string; ferret: string; text: string }[] = [];
  const leadState = (lead: FerretId): LeadState => {
    const record = f.registry.get(lead);
    if (record === undefined) return 'ended';
    if (record.state !== 'stopped') return 'alive';
    const cause = record.cause?.kind;
    return cause === undefined || cause === 'stopped' || cause === 'completed' || cause === 'clean_exit'
      ? 'ended'
      : 'down';
  };
  const line = new StartLine({
    save: async (ferret, queued) => {
      files.set(ferret, queued);
    },
    read: async ferret => files.get(ferret),
    remove: async ferret => {
      files.delete(ferret);
    },
    show: (ferret, waiting) => {
      if (waiting === undefined) shown.delete(ferret);
      else shown.set(ferret, waiting.condition ?? '');
      f.registry.putQueued(ferret, waiting);
    },
    now: () => new Date(clock.now).toISOString(),
    cancelled: (ferret, left) => {
      const lead = left.parent;
      if (lead === undefined || leadState(lead) !== 'alive') return;
      told.push({ lead, ferret, text: cancelledNotice(ferret, left, clock.now) });
    },
  });
  f.service.bindStartLine(line);
  const tick = new StartQueueTick({
    line,
    candidates: () => [...files.keys()].map(id => ferretId(id)),
    hold: () => machine.now,
    leadState,
    release: async ferret => await f.service.releaseOrStay(ferret),
    stop: async (ferret, reason) => {
      await f.service.stop(ferret, 'now', reason);
    },
    tell: async (lead, ferret, text) => {
      told.push({ lead, ferret, text });
    },
    nameOf: ferret => ferret,
    nowMs: () => clock.now,
    log: { warn: () => {} },
  });
  const signal = new AbortController().signal;

  const flags = { moneyLook: true };
  let looks = 0;
  /** One look of the line (5 s), and Loops' own look on every third one: time in steps, timers fired in order. */
  const look = async (): Promise<void> => {
    clock.advance(LOOK_MS);
    const due = timers.filter(each => each.live && each.at <= clock.now).sort((a, b) => a.at - b.at);
    for (const timer of due) {
      timer.live = false;
      timer.fire();
    }
    timers.splice(0, timers.length, ...timers.filter(each => each.live));
    // A living member's reading moves with the clock (Usage reads it again and again); a pending one stays pending.
    for (const [id, spend] of spends) {
      const record = f.registry.get(ferretId(id));
      if (spend.status === 'read' && record !== undefined && record.state !== 'stopped')
        spends.set(id, { ...spend, readAtMs: clock.now });
    }
    looks += 1;
    if (looks % 3 === 0 && flags.moneyLook) await money.tick();
    await tick.run(signal);
  };
  const looksFor = async (ms: number): Promise<void> => {
    for (let spent = 0; spent < ms; spent += LOOK_MS) await look();
  };

  /** A live member of the run in the Ferrets registry; `usd` undefined = its figure is not read yet. */
  const member = async (id: string, usd: number | undefined, parent = 'fern'): Promise<void> => {
    const record: FerretRecord = {
      format: 1,
      id: ferretId(id),
      name: id,
      role: 'helper',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work',
      state: 'working',
      createdAt: T0,
      stateAt: T0,
      parent: ferretId(parent),
    } as FerretRecord;
    f.registry.put(record);
    await f.service.setLoopRun(ferretId(id), { task: run.task, generation: run.generation });
    if (usd !== undefined) spends.set(id, priced(usd, clock.now));
    else spends.delete(id);
    await w.store.admit({
      id,
      task: run.task,
      generation: run.generation,
      project: w.run.project,
      startedAt: clock.now,
      endedAt: null,
      live: true,
    });
  };
  /** The ferret ends (its terminal is gone or it is stopped) in the Ferrets registry: its reserve is given back. */
  const endMember = async (id: string): Promise<void> => {
    await f.service.stop(ferretId(id), 'now', 'ended');
  };
  const read = (id: string, usd: number): void => void spends.set(id, priced(usd, clock.now));
  const unread = (id: string): void => void spends.delete(id);
  const loopsOff = (): void => {
    f.ports.loopStart = () => undefined;
    flags.moneyLook = false;
  };
  const loopsOn = (): void => {
    f.ports.loopStart = () => ({ admit: async input => await money.admit(input) });
    flags.moneyLook = true;
  };
  const open = (): void => void (machine.now = OPEN);
  const hold = (): void => void (machine.now = HELD);
  /** The helper asks to start: the machine holds, so it waits in the line (the one yes of its start is already in). */
  const startHelper = async () => await f.service.start(ASK, AGENT_ORIGIN, { loopRun: run });

  return {
    w,
    f,
    run,
    disk,
    loopsOff,
    loopsOn,
    flags,
    endMember,
    money,
    line,
    tick,
    files,
    shown,
    told,
    spends,
    clock,
    look,
    looksFor,
    member,
    read,
    unread,
    open,
    hold,
    startHelper,
    machine,
  };
}
