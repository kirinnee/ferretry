import type { Instant } from '@ferretry/std';
import { fakeAsks } from '../../support/asks.ts';
import type { FerretState, FerretSummary } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { type FakeBrowsers, fakeBrowsers } from '@ferretry/plugin-browsers/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { LivenessSample, TerminalsApi } from '@ferretry/plugin-terminals/contract';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem, WARDEN_LIVENESS_TICK_SECONDS } from '../../../daemon/subsystem.ts';
import { WARDEN_LIVENESS_JUDGING_SECONDS } from '../../../daemon/features/shared.ts';
import { fakeKernel, wardenConfig } from '../../support/kernel.ts';
import { waitFor } from '../../support/wait-for.ts';

const START = '2026-11-07T12:00:00.000Z';
export const FERRET = ferretId('f1');
const TICK_MS = WARDEN_LIVENESS_TICK_SECONDS * 1000;
/** Looks in one judging unit (30 s): a test's "tick" is a unit, so a script written for a look every 30 s keeps its meaning at a look every 15 s. */
const LOOKS_PER_UNIT = Math.round(WARDEN_LIVENESS_JUDGING_SECONDS / WARDEN_LIVENESS_TICK_SECONDS);

export interface LivenessHostOptions {
  /** The ferret's state: `working` is mid-turn, `idle` has ended its turn (`your-turn`). */
  readonly state?: FerretState;
  /** What Terminals' look at the pane shows in the n-th judging unit of 30 s (1-based; every look of the unit sees the same). */
  readonly sample?: (look: number) => LivenessSample;
  /** The transcript cannot be read (Conversation refuses), so the only evidence is the pane's. */
  readonly transcript?: 'unreadable';
  /** Conversation's one-stat stamp of the transcript, read at every whole look (absent: the port offers none). The tail is read again only when it moves. */
  readonly stamp?: () => string | undefined;
  /** Terminals off: no look at any pane. */
  readonly terminalsOff?: boolean;
  /** Browsers off, or the fake that closes leftovers (default: one that closes one). */
  readonly browsers?: FakeBrowsers | 'off';
  /** `warden.yaml`, as the owner wrote it. */
  readonly config?: unknown;
  /** What else Ferrets' summary of the ferret says: a declared wait, its own nudge and frozen times. */
  readonly ferret?: Partial<FerretSummary>;
  /** A lead `lead1` that started the ferret (its parent), so a word to its lead has somewhere to go: one that works alone, or one the owner chats with. */
  readonly lead?: true | 'interactive';
}

/** Lets queued work run: a few turns of the event loop, not a timer. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
};

/**
 * The Warden's real subsystem over one auto ferret, a Terminals whose pane looks the test scripts, a Browsers that
 * records what it was asked to close, and a manual clock: `ticks(n)` moves it one liveness tick at a time and lets
 * each tick (look, fold, reflex) finish before the next.
 */
export function livenessHost(options: LivenessHostOptions = {}) {
  const fake = fakeKernel({ start: START, config: wardenConfig(options.config) });
  const ferrets = new FakeFerrets();
  ferrets.handle = async id => ferrets.launchOf(id) as never;
  ferrets.add({
    id: FERRET,
    state: options.state ?? 'working',
    mode: 'auto',
    createdAt: START,
    stateAt: START,
    ...(options.lead === undefined ? {} : { parent: 'lead1' }),
    ...options.ferret,
  } as never);
  if (options.lead !== undefined) {
    const mode = options.lead === 'interactive' ? 'interactive' : 'auto';
    ferrets.add({ id: 'lead1', state: 'working', mode, createdAt: START, stateAt: START } as never);
    ferrets.setPrompt('lead1' as never, { turnState: 'working' });
  }
  ferrets.setPrompt(FERRET, { turnState: options.state === 'idle' ? 'your-turn' : 'working' });
  const base = fakeConversation();
  base.setEvents(FERRET, [{ kind: 'message', role: 'assistant', text: 'working', timestamp: START as Instant }]);
  const conversation =
    options.transcript === 'unreadable'
      ? {
          ...base,
          transcriptEvents: async () => {
            throw new Error('the transcript cannot be read');
          },
          transcriptLog: async () => {
            throw new Error('the transcript cannot be read');
          },
        }
      : base;
  let tailReads = 0;
  const reading =
    options.stamp === undefined
      ? conversation
      : {
          ...conversation,
          transcriptStamp: async () => options.stamp?.(),
          transcriptEvents: async (...args: Parameters<typeof base.transcriptEvents>) => {
            tailReads += 1;
            return await base.transcriptEvents(...args);
          },
        };
  let looks = 0;
  /** What each look asked of Terminals: the whole look (the process tree too) or the screen alone. */
  const kinds: Array<'full' | 'screen'> = [];
  const terminals: TerminalsApi = {
    ...fakeTerminals(),
    liveness: async (_ferret, callOptions) => {
      looks += 1;
      kinds.push(callOptions?.screenOnly === true ? 'screen' : 'full');
      return options.sample?.(Math.ceil(looks / LOOKS_PER_UNIT)) ?? {};
    },
  };
  const browsers =
    options.browsers === 'off'
      ? undefined
      : (options.browsers ?? fakeBrowsers({}, undefined, { f1: { closed: 1, leftAlone: [] } }));
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    ferrets,
    conversation: reading,
    asks: fakeAsks(),
    usage: () => undefined,
    board: () => undefined,
    accounts: () => ({ ownerHold: () => false }),
    terminals: () => (options.terminalsOff === true ? undefined : terminals),
    browsers: () => browsers,
    // The tests' thresholds are the quiet host's: this machine's own load must not stretch them.
    hostLoad: () => ({ load1: 0, cores: 1 }),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  return {
    subsystem,
    conversation: base,
    browsers,
    published: fake.published,
    /** The daemon log lines the Warden's journal wrote (`kernel.log.info`). */
    logged: fake.logged,
    looks: () => looks,
    /** How many times the transcript's tail was read as events (once for every look that read it; needs the `stamp` option). */
    tailReads: () => tailReads,
    /** The kind of every look so far, in order. */
    lookKinds: (): readonly ('full' | 'screen')[] => kinds,
    /** Arms the subsystem: the sweep timer and the liveness tick. */
    arm: () => subsystem.arm(),
    /** `n` judging units of 30 s (two looks each at a look every 15 s), every look let finish. */
    ticks: async (n: number): Promise<void> => {
      for (let tick = 0; tick < n * LOOKS_PER_UNIT; tick += 1) {
        const before = looks;
        await fake.clock.advance(TICK_MS);
        // A ferret at its prompt is looked at every second look (30 s): the look in between is skipped, so a short wait is the answer.
        if (options.terminalsOff !== true) {
          if (options.state === 'idle')
            await waitFor(() => looks > before, 'a liveness look', 60).catch(() => undefined);
          else await waitFor(() => looks > before, 'a liveness look');
        }
        await settle();
      }
    },
    /** One sweep, as `POST /v1/warden/run` asks for it, and the kinds it flagged for the ferret. */
    sweep: async (): Promise<readonly string[]> => {
      const view = await subsystem.run(false);
      return view.anomalies.filter(anomaly => anomaly.sessionId === FERRET).map(anomaly => anomaly.kind);
    },
  };
}
