import {
  type DoneCheckPorts,
  type DoneFerret,
  type LeadRequest,
  WardenDoneCheck,
  type WardenSessionView,
} from '../../../daemon/lib/index.ts';
import { isoFromMs } from '../../../daemon/lib/time.ts';
import { session } from '../sweep-harness.ts';

/**
 * A done check over a fake machine for the proof scenarios of the done check (lifecycle-5, lifecycle-6): one idle ferret
 * whose facts the test names, a clock it moves, and the record of what was asked, stopped and told. Cut down from the
 * world of `done-check-service.test.ts`, which keeps the full set of refusals.
 */

export const START = Date.parse('2026-12-20T20:00:00.000Z');
export const MIN = 60_000;
export const IDLE_AT = START;
const HEAD = 'a'.repeat(40);

/** A ferret that goes idle at the start of the run, with a verdict for PR 40 and a task whose PR 12 is merged. */
export const idleFerret = (overrides: Partial<DoneFerret> = {}): DoneFerret => ({
  sessionId: 'f1',
  name: 'name-f1',
  launch: 'pane-f1',
  handle: 'pane-f1',
  state: 'idle',
  mode: 'auto',
  reviewer: false,
  waiting: false,
  finished: false,
  work: 'pushed',
  reports: [{ text: '40 r1: READY @aaaaaaaaaa', originatedAtMs: IDLE_AT - 2 * MIN - 1000 }],
  launchStartMs: IDLE_AT - 60 * MIN,
  pull: { number: 40, state: 'open', headSha: HEAD },
  idleSince: isoFromMs(IDLE_AT),
  liveHelpers: 0,
  pending: 'none',
  held: undefined,
  task: { id: 'T-f1', category: 'active', prs: [{ number: 12, state: 'merged', mergedAtMs: START - 60 * MIN }] },
  ...overrides,
});

export function doneWorld(facts: DoneFerret) {
  const view = (() => {
    const base = session({
      id: 'f1',
      status: 'running',
      state: { turnState: 'your-turn', turnStateAt: facts.idleSince },
    });
    return { ...base, config: { ...base.config, teammate: 'name-f1' } } as WardenSessionView;
  })();
  let now = START;
  let memory: Record<string, readonly string[]> = {};
  const asked: string[] = [];
  const askedAt: number[] = [];
  const stopped: { at: number; reason: string }[] = [];
  const told: LeadRequest[] = [];
  const ports: DoneCheckPorts = {
    config: async () => ({ enabled: true, mayNudge: true, mayKill: true }),
    fresh: async () => [view],
    facts: async () => facts,
    held: async () => facts.held,
    idleSince: async () => facts.idleSince,
    composerEmpty: async () => true,
    ask: async (id, message) => {
      asked.push(`${id}:${message}`);
      askedAt.push(now);
      return { delivered: true };
    },
    stopIf: async (_id, _handle, reason, confirm) => {
      if (!(await confirm())) return 'declined';
      stopped.push({ at: now, reason });
      return 'stopped';
    },
    offlineNow: async () => false,
    lead: async request => {
      told.push(request);
      return 'lead';
    },
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    record: async () => {},
    journal: { record: () => {} },
    nowMs: () => now,
  };
  const check = new WardenDoneCheck(ports);
  return {
    asked,
    askedAt,
    stopped,
    told,
    look: async () => await check.look(),
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}
