import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { err } from '@ferretry/std';
import type { RoundRunConfig } from '../../contract/index.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import type { StepOutcome } from '../../daemon/lib/rounds/round-waits.ts';
import { moneyWorld } from './money-world.ts';
import { facts } from './rounds-facts.ts';
import { CONFIG } from './rounds-rig.ts';

/** One look of the daemon. Time moves in these steps only: a look counts at most 30 s, so one long jump would count as nothing. */
export const LOOK_MS = 15_000;

/**
 * The runner, the money and the owner's item as ONE world, so that a wait can really be entered and left:
 *  - the runner is built AFTER the money it asks, and the money stops runs through THAT runner;
 *  - a start goes through the money door as the real one does, so a role is a member and holds a reserve;
 *  - a ferret that ends has ended for the runner and for the money;
 *  - the clock fires what waits on it, and the figure of a living ferret is read at every look unless a test holds it back;
 *  - the item is the real one, raised through Asks' own stub.
 */
export async function drivenRig(config: RoundRunConfig = CONFIG) {
  const w = await moneyWorld({ config });
  const { r, records, store } = w;
  const { fakes } = r;
  const spent = new Map<string, number>();
  /** Ferrets whose spend Usage does not read; everybody else's is read at every look. */
  const unread = new Set<string>();
  const usageOff = { is: false };
  const timers = new Set<{ readonly at: number; readonly fire: () => void }>();

  const settle = (id: string): void => {
    const record = records.get(id);
    if (record !== undefined && record.state !== 'stopped')
      records.set(id, { ...record, state: 'stopped', stateAt: new Date(fakes.now).toISOString() } as never);
    if (fakes.standings.has(id)) fakes.end(id);
  };
  const stopFerret = w.ferrets.stop.bind(w.ferrets);
  w.ferrets.stop = async (id, ...rest) => {
    const answer = await stopFerret(id, ...rest);
    settle(id);
    return answer;
  };
  const asks = new StubAsksV2Store().view('loops');
  const items = moneyItems({ displayZone: () => undefined, recoveryPending: async () => true, asks: () => asks });
  w.deps.usage = (() => (usageOff.is ? undefined : w.usage)) as never;
  w.deps.after = (ms, fire) => {
    const timer = { at: fakes.now + ms, fire };
    timers.add(timer);
    return () => timers.delete(timer);
  };
  w.deps.tell = async stops => await items.reconcile(stops);
  const money = new MoneyService(w.deps);
  fakes.money = money;

  const plain = fakes.ferrets;
  fakes.ferrets = {
    ...plain,
    start: async request => {
      const id = `fy-${request.requestId.split(':').slice(1).join('-')}`;
      const run = request.run;
      if (run === undefined) throw new Error('a role without its run');
      const answer = await money.admit({
        ferret: id,
        run,
        by: 'start',
        intent: request.requestId,
        signal: new AbortController().signal,
      });
      if (!answer.allow)
        return err(
          answer.refusal === undefined
            ? (answer.sentence ?? 'refused')
            : { ...answer.refusal, sentence: answer.sentence ?? 'refused' },
        );
      const known = records.has(id);
      if (!known) {
        fakes.started.push(request);
        fakes.standings.set(id, 'live');
        begin(id, run.task, run.generation, 0);
      }
      return { ok: true, value: { ferret: id } };
    },
    stop: async (id, reason) => {
      await plain.stop(id, reason);
      settle(id);
    },
  };
  /** A living ferret with its record and its figure. */
  const begin = (id: string, task: string, generation: number, usd: number): void => {
    records.set(id, {
      id: id as FerretId,
      name: id,
      role: 'helper',
      harness: 'fake',
      runner: 'tmux',
      folder: '/work/example',
      state: 'working',
      createdAt: new Date(fakes.now).toISOString(),
      stateAt: new Date(fakes.now).toISOString(),
      loopRun: { task, generation },
    } as never);
    spent.set(id, usd);
  };
  /** A living ferret of another task on the same project, a member of its run. */
  const neighbour = async (id: string, usd: number, task = 'F99'): Promise<void> => {
    begin(id, task, 1, usd);
    await store.admit({
      id,
      task,
      generation: 1,
      project: w.run.project,
      startedAt: fakes.now,
      endedAt: null,
      live: true,
    });
  };
  const board = fakes.board;
  fakes.board = {
    ...board,
    facts: async task => (task === w.run.task ? await board.facts(task) : facts({ task })),
  };
  w.deps.facts = fakes.board.facts;

  const read = (): void => {
    for (const [id, usd] of spent) {
      if (unread.has(id)) w.spends.delete(id);
      else
        w.spends.set(id, {
          status: 'read',
          readAtMs: fakes.now,
          turns: 1,
          calls: 1,
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
        });
    }
  };

  let runner = r.build();
  w.deps.stopRun = async (row, sentence) => await runner.stopForMoney(row, sentence);
  const seen: { readonly task: string; readonly outcome: StepOutcome }[] = [];
  const watch = (): void => {
    const step = runner.step.bind(runner);
    runner.step = async row => {
      const outcome = await step(row);
      seen.push({ task: row.task, outcome });
      return outcome;
    };
  };
  watch();

  /** `n` looks: 15 s each, what waits on the clock fires, the figures are read, and the runner makes its pass. */
  const looks = async (n: number): Promise<void> => {
    for (let index = 0; index < n; index += 1) {
      fakes.advance(LOOK_MS);
      for (const timer of [...timers])
        if (timer.at <= fakes.now) {
          timers.delete(timer);
          timer.fire();
        }
      read();
      await runner.tick();
    }
  };
  /** The reason the last look gave for a task, or `undefined` when it did not wait (or the run is over). */
  const waitOf = (task = w.run.task): string | undefined => {
    const last = seen.filter(each => each.task === task).at(-1)?.outcome;
    return last !== undefined && 'waits' in last ? last.waits : undefined;
  };
  return {
    ...w,
    fakes,
    money,
    looks,
    waitOf,
    seen,
    spent,
    unread,
    usageOff,
    neighbour,
    /** The ferret has ended, for the runner and for the money. */
    end: settle,
    restart: (): void => {
      runner = r.build();
      watch();
    },
    toLead: (lead = 'fy-lead'): string[] => fakes.sent.filter(each => each.ferret === lead).map(each => each.message),
    items: async () => (await asks.find({ state: ['open'] })).rows,
    state: async (task = w.run.task) => (await r.runs.get(task))?.state,
  };
}
export type Driven = Awaited<ReturnType<typeof drivenRig>>;
