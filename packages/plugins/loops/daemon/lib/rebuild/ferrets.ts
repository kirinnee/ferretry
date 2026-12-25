/** The engine's ferrets, over the Ferrets port. */
import {
  endedWhy,
  type FerretEndCause,
  type FerretId,
  type FerretsApi,
  type LaunchOrigin,
} from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import type { LoopFerrets, LoopParts, SeatLook, SeatStop } from './ports.ts';
import type { MissingRuntimes } from './runtimes-here.ts';

const agent = (ferret: string): LaunchOrigin => ({ kind: 'agent', ferret: ferret as FerretId });

/** Refusals that go by themselves: the start rules said not now, the login has nothing left, the machine is full and so is its line. */
const WAITS: readonly string[] = ['refused', 'login_unavailable', 'runner_unavailable'];

/**
 * The start line speaks in a whole phrase ("waits for memory, 2 ahead of it, starts by itself"); what is waited for stands between. Every
 * place that shows it says "waits for" itself, so the phrase whole would say it twice.
 */
const lineFor = (condition: string): string =>
  condition.replace(/^wait(?:s|ing) for /u, '').replace(/, starts by itself$/u, '');

type Port = Pick<
  FerretsApi,
  'start' | 'resume' | 'stop' | 'get' | 'children' | 'rosterComplete' | 'causes' | 'reservationOf'
>;

export function loopFerrets(ferrets: Port, today: LoopParts['ferrets'], missing: MissingRuntimes): LoopFerrets {
  /** Who ended a ferret that did not say it was done: the newest cause line, read as facts only. */
  const stopOf = async (ferret: string, cause: FerretEndCause, atMs: number): Promise<SeatStop> => {
    const said = endedWhy(cause) ?? `it ended before it said it was done (${cause.kind})`;
    const read = await ferrets.causes?.(ferret as FerretId).catch(() => undefined);
    if (read?.kind !== 'read') return { by: 'unread', why: said, atMs };
    // The loop's own acts say nothing about why the builder ended: its stop of a living builder before a wake, and the wake itself (a revive
    // asked for by the builder's own id, or by this plugin).
    const own = (line: (typeof read.causes)[number]): boolean =>
      (line.act === 'stop' || line.act === 'revive') &&
      ((line.actor.kind === 'plugin' && (line.actor.id === 'loops' || line.actor.id === 'loop')) ||
        (line.act === 'revive' && line.actor.kind === 'ferret' && line.actor.id === ferret));
    const newest = read.causes.filter(line => !own(line)).at(-1);
    // `stopped` with no stop on record last is a ferret on its way back (Restart CLI, a move to another login: Ferrets writes the revive
    // before it lets the old terminal go); a dead program (`terminal_gone` and the like) is another stop.
    if (newest?.act !== 'stop')
      return cause.kind === 'stopped'
        ? { by: 'unread', why: 'it is being brought back or its end is not recorded yet', atMs }
        : { by: 'other', why: said, atMs };
    const { actor } = newest;
    if (actor.kind === 'plugin' && actor.id === 'usage')
      return { by: 'limit', why: 'its login ran out of what it may spend', atMs };
    const who =
      actor.kind === 'owner'
        ? 'the owner stopped it'
        : actor.kind === 'warden'
          ? 'the Warden stopped it'
          : actor.kind === 'ferret'
            ? actor.id === ferret
              ? 'it gave up and said so: read what it said last'
              : 'its lead stopped it'
            : actor.kind === 'plugin'
              ? `the ${actor.id} plugin stopped it`
              : said;
    return { by: 'other', why: who, atMs };
  };
  const look = async (ferret: string): Promise<SeatLook> => {
    // Asked first: a roster that is still loading after a restart does not know the ferret yet, which is no sign that it ended.
    const complete = (await ferrets.rosterComplete?.()) !== false;
    const seen = await ferrets.get(ferret as FerretId);
    // A ferret nobody knows any more ended in a way nobody recorded: it did not say it was done.
    if (seen === undefined)
      return complete
        ? { standing: 'gone', stop: { by: 'other', why: 'its record is gone', atMs: 0 } }
        : { standing: 'live' };
    if (seen.state === 'stopped') {
      const standing = await today.standing(ferret);
      // Only the ferret's own done is an end of work; with no cause on record nobody can say it was done.
      if (standing !== 'ended' || seen.cause?.kind === 'completed') return { standing };
      const atMs = Date.parse(seen.stateAt);
      if (seen.cause === undefined)
        return { standing, stop: { by: 'unread', why: 'it ended and no cause is on record', atMs } };
      return { standing, stop: await stopOf(ferret, seen.cause, atMs) };
    }
    // Only a ferret that has not begun waits for the machine: one that runs may say "waiting" about its own work.
    return seen.state === 'starting' && seen.waiting?.condition !== undefined
      ? { standing: 'live', waitsFor: lineFor(seen.waiting.condition) }
      : { standing: 'live' };
  };
  /** The ferret and everybody below it, the ferret first: a lead that runs could start another helper. */
  const tree = (ferret: string): readonly string[] => [
    ferret,
    ...ferrets.children(ferret as FerretId).flatMap(child => tree(child)),
  ];
  const lives = async (ferret: string): Promise<boolean> => (await look(ferret)).standing === 'live';
  return {
    start: async request => {
      const started = await ferrets.start(
        {
          parent: request.lead as FerretId,
          role: 'helper',
          runtime: request.runtime,
          folder: request.folder,
          prompt: request.prompt,
          by: 'loop',
          mayWait: true,
          options: { mode: 'auto', title: request.title },
        },
        agent(request.lead),
        { requestId: request.requestId },
      );
      if (started.ok) return ok({ ferret: started.value });
      const { error } = started;
      if (error.code === 'failed' && error.over === true) return err({ why: error.reason, kind: 'over' });
      // The FIRST answer of a launch that failed carries no `over` (only a later ask of the same id hears it); the reservation says it at once:
      // recorded stopped, start_failed, no terminal held. A loop never names a machine (Ferrets refuses a plugin that does), so it is this one.
      if (error.code === 'failed') {
        try {
          if ((await ferrets.reservationOf(request.requestId))?.state === 'failed')
            return err({ why: error.reason, kind: 'over' });
        } catch {
          // A reservation that cannot be read leaves the answer as it was: a failure, tried again at the next look.
        }
      }
      // A runtime that was taken away is refused in the same way as one that is used up, and only the second comes back.
      const waits = WAITS.includes(error.code) && (await missing([request.runtime])).length === 0;
      return err({ why: error.reason, kind: waits ? 'waits' : 'error' });
    },
    look,
    /** When the ferret was last started or brought back, from its cause record; `undefined` when that cannot be read. */
    lastStart: async ferret => {
      const read = await ferrets.causes?.(ferret as FerretId).catch(() => undefined);
      if (read?.kind !== 'read') return undefined;
      const line = read.causes.findLast(each => each.act !== 'stop');
      const at = line === undefined ? Number.NaN : Date.parse(line.at);
      return Number.isNaN(at) ? undefined : at;
    },
    reserved: async requestId => {
      try {
        return (await ferrets.reservationOf(requestId)) === undefined ? 'none' : 'held';
      } catch {
        return 'unreadable';
      }
    },
    wake: async (ferret, words) => {
      const woken = await ferrets.resume(ferret as FerretId, words, { origin: agent(ferret), automatic: true });
      return woken.ok ? ok(undefined) : err(woken.error.reason);
    },
    stopAll: async (ferret, reason) => {
      let left = 0;
      for (const each of tree(ferret)) {
        try {
          if (!(await lives(each))) continue;
          await ferrets.stop(each as FerretId, 'polite', reason);
          if (await lives(each)) left += 1;
        } catch {
          // A terminal that cannot be killed makes the stop throw: that one still runs, and the others are stopped all the same.
          left += 1;
        }
      }
      return left;
    },
    living: async ferret => (await Promise.all(tree(ferret).map(lives))).filter(Boolean).length,
    leadStanding: async lead => await today.leadStanding(lead),
    missing,
  };
}
