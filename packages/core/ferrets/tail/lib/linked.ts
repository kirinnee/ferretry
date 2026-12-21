/**
 * WHAT A TAIL HOST SERVES ONLY ON A LINKED MACHINE (FT-24 part b): `tails.start` and `tails.stop`, what it holds added to
 * `tails.resume`, and a look each second at what its owner asked to stop. The daemon's own Tail host has no consent to read,
 * so it serves none of this and answers the bus's `unknown-method`.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { BusPayload, LinkConsent, LinkedFerrets } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import type { TailHost } from './host.ts';
import type { HostRunner, Starts } from './starts.ts';

/** How often what is to be stopped is looked at. */
const STOPS_MS = 1_000;
/** Every this many looks, the ferrets that ended by themselves are recorded. */
const LOOKS_PER_SETTLE = 10;

type Served = Pick<TailHost, 'methods' | 'handlers'>;

export interface LinkedStarts extends Served {
  start(): void;
  stop(): void;
}

export interface LinkedDeps {
  readonly starts: Starts;
  readonly stops: LinkConsent['stops'];
  readonly clock: Pick<Clock, 'every'>;
  readonly say: (line: string) => void;
}

/** The kernel's ferrets of a linked machine, asked by names alone: the start path is given no path and no command. */
export function runnerOf(ferrets: LinkedFerrets): HostRunner {
  return {
    start: async ({ ferretId, harness, model, effort, mode, conversation, instructions, prompt }, folder) =>
      await ferrets.start({
        ferret: ferretId,
        harness,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        mode,
        conversation,
        instructions,
        ...(prompt === undefined ? {} : { prompt }),
        folder,
      }),
    stop: ferrets.stop,
    alive: ferrets.alive,
  };
}

export function withStarts(host: Served, deps: LinkedDeps): LinkedStarts {
  let cancel: Cancel | undefined;
  let looking = false;
  let looks = 0;
  const look = async (): Promise<void> => {
    if (looking) return;
    looking = true;
    try {
      const orders = await deps.stops();
      if (orders.revoked) await deps.starts.stopAll(undefined, 'the daemon revoked this machine');
      else if (orders.folders.length > 0)
        await deps.starts.stopAll(orders.folders, 'its folder was taken back with --stop');
      looks += 1;
      if (looks % LOOKS_PER_SETTLE === 0) await deps.starts.settle();
    } catch {
      deps.say('what runs here could not be looked after; looking again');
    } finally {
      looking = false;
    }
  };
  const answer = async (work: () => Promise<unknown>) => {
    try {
      return { ok: true as const, value: (await work()) as BusPayload };
    } catch {
      // The ledger could not be read or written: said, and never read as "nothing ran".
      deps.say('the launch ledger could not be used');
      return { ok: true as const, value: { answer: 'refused', reason: 'that machine cannot read its own records' } };
    }
  };
  return {
    methods: { ...host.methods, 'tails.start': { effect: 'none' }, 'tails.stop': { effect: 'none' } },
    handlers: {
      ...host.handlers,
      'tails.start': async body => await answer(async () => await deps.starts.start(body)),
      'tails.stop': async body => await answer(async () => await deps.starts.stop(body)),
      'tails.resume': async body => {
        const held = await (host.handlers['tails.resume'] as NonNullable<(typeof host.handlers)[string]>)(body);
        if (!held.ok) return held;
        // `null`: the ledger could not be read, which is not the same as nothing running here.
        const launched = await deps.starts.held().catch(() => ({ ledger: null, launches: null }));
        return {
          ok: true,
          value: { ...(held.value as Record<string, unknown>), ...launched } as unknown as BusPayload,
        };
      },
    },
    start: () => {
      // What the last run left half done is settled first, then what is to be stopped.
      void deps.starts
        .reconcile()
        .catch(() => deps.say('the launch ledger could not be used'))
        .then(look);
      cancel = deps.clock.every(milliseconds(STOPS_MS), () => void look());
    },
    stop: () => {
      cancel?.();
      cancel = undefined;
    },
  };
}
