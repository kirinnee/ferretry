/**
 * START AND STOP, ON A LINKED MACHINE (FT-24 part b). What this machine will and will not do for its daemon, in order:
 * the request is parsed closed; one thing at a time per ferret; a start happens once (the ledger is written before anything
 * that can run); consent is read at each start and again just before the runner; and a stop never needs consent. With no
 * runner nothing can start, and nothing is written for a start that was not made.
 */
import { type HostControlAnswerWire, HostStopRequestSchema } from '../../contract/tail/control-wire.ts';
import {
  type HostStartAnswerWire,
  type HostStartRequest,
  HostStartRequestSchema,
} from '../../contract/tail/start-wire.ts';

/** The most ferrets one linked machine runs for its daemon. */
export const HOST_FERRETS_MAX = 8;
/** How many ended launches the daemon is told of; an older one it learns by asking the same start again. */
const ENDED_TOLD = 200;
/** How long a pane is asked to end before it is ended outright. */
const PATIENCE_MS = 30_000;

export interface LaunchEntry {
  readonly launch: number;
  /** Of the whole request: the same number with another body is another start, and is refused. */
  readonly digest: string;
  readonly state: 'starting' | 'running' | 'stopped' | 'failed';
  /** The allowed folder's name, so it can be taken back with its ferrets. */
  readonly folder: string;
  /** Why a failed start failed. */
  readonly sentence?: string;
  /** It runs, and its first prompt is `not-typed` (certain) or `unknown`; absent: typed, or there was none. */
  readonly prompt?: 'not-typed' | 'unknown';
}

/** Every ferret this machine was asked to start, kept across a restart of the host. */
export interface LaunchLedger {
  /** This ledger's own id, made once and kept with it. */
  readonly id: () => Promise<string>;
  /** By ferret, in the order last written: the oldest first. */
  readonly all: () => Promise<ReadonlyMap<string, LaunchEntry>>;
  /** Only those `starting` or `running`: a handful, however many have ended. */
  readonly live: () => Promise<ReadonlyMap<string, LaunchEntry>>;
  /**
   * The newest launch number asked for a ferret the ledger NO LONGER HOLDS (an ended launch pruned to keep it small), or
   * `undefined`. Pruning drops the row, never the fact that the start was asked: a replay cannot run it again.
   */
  readonly forgotten: (ferret: string) => Promise<number | undefined>;
  /** Resolves once it is on disk. */
  readonly put: (ferret: string, entry: LaunchEntry) => Promise<void>;
}

/** An allowed folder as this machine resolves it now; `identity` changes when another folder is at the path. */
export type FolderNow =
  | { readonly path: string; readonly identity: string; readonly harness: readonly string[]; readonly auto: boolean }
  | { readonly refused: string };

export interface HostRunner {
  /**
   * Starts the ferret's harness in the allowed folder of that name, under a name only this ferret has. `failed` only when
   * nothing runs; a throw is "cannot tell". It is given no path: whoever runs it reads consent again and takes its own.
   */
  readonly start: (
    request: HostStartRequest,
    folder: { readonly name: string; readonly identity: string },
  ) => Promise<{ readonly failed?: string; readonly prompt?: 'not-typed' | 'unknown' }>;
  /** Stops that ferret's own pane and no other; true once nothing of it runs (also when nothing did). */
  readonly stop: (ferret: string, how: 'polite' | 'now') => Promise<boolean>;
  /** `false` only when proved that nothing of it runs; `undefined` when that cannot be told now. */
  readonly alive: (ferret: string) => Promise<boolean | undefined>;
}

export interface StartPorts {
  readonly ledger: LaunchLedger;
  /** Consent, read now. */
  readonly folder: (name: string) => Promise<FolderNow>;
  readonly signedIn: (harness: string) => Promise<boolean>;
  /** Absent: this host cannot start ferrets. */
  readonly runner?: HostRunner;
  readonly digest: (text: string) => string;
  readonly nowMs: () => number;
  /** A line for this machine's owner: ids and names only. */
  readonly say: (line: string) => void;
}

interface HeldLaunch {
  readonly ferretId: string;
  readonly launch: number;
  readonly state: LaunchEntry['state'];
  readonly prompt?: LaunchEntry['prompt'];
}

export interface Starts {
  start(body: unknown): Promise<HostStartAnswerWire>;
  stop(body: unknown): Promise<HostControlAnswerWire>;
  /** Stops every ferret in these folders (all of them when none is named): a folder taken back, or a revoked machine. */
  stopAll(folders: readonly string[] | undefined, why: string): Promise<void>;
  /**
   * Looks at what is held as `starting` or `running`: a ferret that ended by itself is recorded and what is left of it
   * removed, and a start that could not be told is settled once it can be.
   */
  settle(): Promise<void>;
  /** At the host's start: settles what the last one left half done. Nothing is ever started again here. */
  reconcile(): Promise<void>;
  /**
   * What runs here and what ended lately, for the daemon to ask: the ledger's id, and each ferret's launch, a start that
   * has arrived and not reached the ledger yet included, so "not listed" is never said of a start still on its way.
   */
  held(): Promise<{ ledger: string; launches: readonly HeldLaunch[] }>;
}

const live = (entry: LaunchEntry): boolean => entry.state === 'starting' || entry.state === 'running';
/** A start for a number the ledger pruned: asked, ended, and not to be made again. */
const PRUNED = 'that start was asked before and has ended here; it is not made again';
/** The sentence for an act aimed at a ledger this machine no longer has. */
const REPLACED = (done: 'started' | 'stopped'): string =>
  `this machine’s records are not the ones the daemon last read (they were replaced): nothing was ${done}`;
const refuse = (reason: string) => ({ answer: 'refused' as const, reason: reason.slice(0, 512) });

/** Work for one key runs one after the other, in the order it was asked; a failure does not stop the next. */
function queues() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (tails.get(key) ?? Promise.resolve()).then(work, work);
    // The keys come from outside: one goes when its last work is done.
    const settled: Promise<void> = next
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (tails.get(key) === settled) tails.delete(key);
      });
    tails.set(key, settled);
    return await next;
  };
}

/** The request's one spelling: the schema's own key order, whatever order it arrived in. */
const spelled = (request: HostStartRequest): string => JSON.stringify(request);

const ran = (prompt: LaunchEntry['prompt']): HostStartAnswerWire => ({
  answer: 'running',
  ...(prompt === undefined ? {} : { prompt }),
});

/** What the owner of the machine is told of a first prompt that is not known to have arrived. */
const PROMPT_SAID = {
  'not-typed': ', its first prompt NOT typed',
  unknown: ', its first prompt may or may not have been typed',
} as const;

export function createStarts(ports: StartPorts): Starts {
  const inTurn = queues();
  /** Counting what runs and writing `starting` is one step for the whole machine. */
  const admission = queues();
  /** Starts asked and not yet answered, by the object each call owns. */
  const arrived = new Set<{ readonly ferretId: string; readonly launch: number }>();
  /** Panes that would not end, by when they were first asked. */
  const stubborn = new Map<string, number>();
  /** `starting` written so far, and how many there were when nothing was found running: then there is nothing to read. */
  let begun = 0;
  let quietAt = -1;

  const answered = (entry: LaunchEntry): HostStartAnswerWire => {
    if (entry.state === 'running') return ran(entry.prompt);
    if (entry.state === 'stopped') return { answer: 'stopped' };
    if (entry.state === 'starting') return { answer: 'unknown' };
    return refuse(entry.sentence ?? 'that start failed');
  };

  const consented = async (request: HostStartRequest) => {
    const folder = await ports.folder(request.folder);
    if ('refused' in folder) return folder;
    if (!folder.harness.includes(request.harness))
      return { refused: `${request.folder} is not allowed for ${request.harness}: allow it on that machine` };
    if (request.mode === 'auto' && !folder.auto)
      return { refused: `${request.folder} is not allowed for auto ferrets: allow it with --auto on that machine` };
    return folder;
  };

  const startOne = async (request: HostStartRequest): Promise<HostStartAnswerWire> => {
    const id = request.ferretId;
    const digest = ports.digest(spelled(request));
    // The records this start was placed against must be the ones here: a state folder that was replaced is another ledger.
    if ((await ports.ledger.id()) !== request.ledger) return refuse(REPLACED('started'));
    const held = (await ports.ledger.all()).get(id);
    if (held !== undefined) {
      if (request.launch < held.launch) return refuse('a later start of this ferret was already asked');
      if (request.launch === held.launch)
        return held.digest === digest ? answered(held) : refuse('this launch number was used for another start');
      if (live(held)) return refuse('this ferret still runs here: stop it first');
    } else {
      // Not held: new here, or ended and pruned. A pruned one is never new: a number asked once is not made again.
      const pruned = await ports.ledger.forgotten(id);
      if (pruned !== undefined && request.launch <= pruned) return refuse(PRUNED);
    }
    const folder = await consented(request);
    if ('refused' in folder) return refuse(folder.refused);
    if (!(await ports.signedIn(request.harness))) return refuse(`this machine is not signed in to ${request.harness}`);
    const runner = ports.runner;
    if (runner === undefined) return { answer: 'not-available' };
    const entry = { launch: request.launch, digest, folder: request.folder } as const;
    const full = await admission('', async () => {
      const running = [...(await ports.ledger.all()).values()].filter(live).length;
      if (running >= HOST_FERRETS_MAX) return true;
      stubborn.delete(id);
      try {
        await ports.ledger.put(id, { ...entry, state: 'starting' });
      } finally {
        begun += 1;
      }
      return false;
    });
    if (full) return refuse(`this machine already runs ${HOST_FERRETS_MAX} ferrets, the most it takes`);
    // From here `starting` is on disk: whatever goes wrong, this machine cannot say that nothing runs.
    try {
      return await launch(request, folder.identity, runner, entry);
    } catch {
      ports.say(`start: ferret ${id}: this machine cannot tell how it ended`);
      return { answer: 'unknown' };
    }
  };

  /** The start itself, once `starting` is on disk. */
  const launch = async (
    request: HostStartRequest,
    identity: string,
    runner: HostRunner,
    entry: Omit<LaunchEntry, 'state'>,
  ): Promise<HostStartAnswerWire> => {
    const id = request.ferretId;
    const fail = async (sentence: string): Promise<HostStartAnswerWire> => {
      // Whatever got as far as a pane is taken down; the entry stays `starting` if it would not go.
      const gone = await runner.stop(id, 'now');
      if (gone) await ports.ledger.put(id, { ...entry, state: 'failed', sentence });
      ports.say(`start failed: ferret ${id}: ${sentence}`);
      return gone ? refuse(sentence) : { answer: 'unknown' };
    };
    // Again, just before the runner: the folder must still be the one that was checked.
    const again = await consented(request);
    if ('refused' in again) return await fail(again.refused);
    if (again.identity !== identity) return await fail(`another folder is at ${request.folder} now`);
    // A throw is "cannot tell", answered above: the entry stays `starting` until a stop or the host's next start.
    const started = await runner.start(request, { name: request.folder, identity });
    if (started.failed !== undefined) return await fail(started.failed);
    const { prompt } = started;
    await ports.ledger.put(id, { ...entry, state: 'running', ...(prompt === undefined ? {} : { prompt }) });
    ports.say(`started: ferret ${id} in ${request.folder}${prompt === undefined ? '' : PROMPT_SAID[prompt]}`);
    return ran(prompt);
  };

  /** Stops one ferret this machine holds; the caller has its turn. */
  const stopHeld = async (
    ferret: string,
    how: 'polite' | 'now',
    bound?: { readonly ledger: string; readonly launch: number },
  ): Promise<HostControlAnswerWire> => {
    if (bound !== undefined && (await ports.ledger.id()) !== bound.ledger) return refuse(REPLACED('stopped'));
    const held = (await ports.ledger.all()).get(ferret);
    if (held === undefined) return refuse('this machine did not start that ferret');
    if (bound !== undefined && held.launch !== bound.launch)
      return refuse('that is not the launch of this ferret that runs here: nothing was stopped');
    if (!live(held)) {
      stubborn.delete(ferret);
      return { answer: 'done' };
    }
    if (ports.runner === undefined) return refuse('this host cannot stop ferrets: update it on that machine');
    if (!(await ports.runner.stop(ferret, how))) return refuse('it would not end; nothing was recorded as stopped');
    await ports.ledger.put(ferret, { ...held, state: 'stopped' });
    stubborn.delete(ferret);
    ports.say(`stopped: ferret ${ferret}`);
    return { answer: 'done' };
  };

  /**
   * One held ferret against what the machine can prove; the caller has its turn, so a `starting` seen here belongs to a
   * start that is over and could not be told. Nothing changes while it cannot be told.
   */
  const settleOne = async (ferret: string, held: LaunchEntry): Promise<void> => {
    const runner = ports.runner;
    if (runner === undefined || !live(held)) return;
    const alive = await runner.alive(ferret);
    if (alive === undefined) return;
    if (alive) {
      if (held.state === 'running') return;
      // It came up after all. The start may have thrown after the prompt went in, so it is never sent again by itself.
      await ports.ledger.put(ferret, { ...held, state: 'running', prompt: 'unknown' });
      ports.say(`started: ferret ${ferret}, seen only now${PROMPT_SAID.unknown}`);
      return;
    }
    // Its corpse pane and any child it left go too; while they will not, it stays as it is and is tried again.
    if (!(await runner.stop(ferret, 'now'))) return;
    if (held.state === 'running') {
      await ports.ledger.put(ferret, { ...held, state: 'stopped' });
      ports.say(`ended: ferret ${ferret}`);
    } else {
      await ports.ledger.put(ferret, { ...held, state: 'failed', sentence: 'it never came up' });
      ports.say(`start failed: ferret ${ferret}: it never came up`);
    }
  };

  return {
    settle: async () => {
      for (const ferret of (await ports.ledger.live()).keys())
        await inTurn(ferret, async () => {
          const held = (await ports.ledger.live()).get(ferret);
          if (held !== undefined) await settleOne(ferret, held);
        });
    },
    start: async body => {
      const parsed = HostStartRequestSchema.safeParse(body);
      if (!parsed.success) return refuse('bad request');
      // Named from the moment it arrives, before anything is waited for.
      const coming = { ferretId: parsed.data.ferretId, launch: parsed.data.launch };
      arrived.add(coming);
      try {
        return await inTurn(coming.ferretId, async () => await startOne(parsed.data));
      } finally {
        arrived.delete(coming);
      }
    },
    stop: async body => {
      const parsed = HostStopRequestSchema.safeParse(body);
      if (!parsed.success) return refuse('bad request');
      const { ferretId, how, ledger, launch } = parsed.data;
      return await inTurn(ferretId, async () => await stopHeld(ferretId, how, { ledger, launch }));
    },
    stopAll: async (folders, why) => {
      if (quietAt === begun) return;
      const seen = begun;
      const all = [...(await ports.ledger.all())];
      if (!all.some(([, entry]) => live(entry))) {
        quietAt = seen;
        return;
      }
      // A start not yet written here is stopped by its own second look at consent, just before the runner.
      const wanted = all.filter(([, entry]) => folders === undefined || folders.includes(entry.folder));
      await Promise.all(
        wanted.map(async ([ferret]) =>
          inTurn(ferret, async () => {
            const held = (await ports.ledger.all()).get(ferret);
            if (held === undefined || !live(held)) return;
            const since = stubborn.get(ferret);
            if (since === undefined) ports.say(`stopping ferret ${ferret}: ${why}`);
            const how = since !== undefined && ports.nowMs() - since >= PATIENCE_MS ? 'now' : 'polite';
            const done = await stopHeld(ferret, how);
            // Said once per ferret: this is asked each second.
            if (done.answer === 'refused' && since === undefined) {
              stubborn.set(ferret, ports.nowMs());
              ports.say(`ferret ${ferret} was NOT stopped: ${done.reason}`);
            }
          }),
        ),
      );
    },
    reconcile: async () => {
      for (const [ferret, seen] of await ports.ledger.all()) {
        if (!live(seen)) continue;
        await inTurn(ferret, async () => {
          // Read again in the turn: a stop or a newer start may have come first.
          const held = (await ports.ledger.all()).get(ferret);
          if (held === undefined || held.launch !== seen.launch || held.state !== seen.state) return;
          if (held.state === 'starting') {
            if (ports.runner !== undefined && !(await ports.runner.stop(ferret, 'now'))) return;
            const sentence = 'the host restarted during the start';
            await ports.ledger.put(ferret, { ...held, state: 'failed', sentence });
          } else await settleOne(ferret, held);
        });
      }
    },
    held: async () => {
      // Taken before the ledger is read: a start that finishes meanwhile is in one or the other.
      const coming = [...arrived];
      const ledger = await ports.ledger.id();
      const all = [...(await ports.ledger.all())];
      const newest = new Set(all.filter(([, entry]) => !live(entry)).slice(-ENDED_TOLD));
      const told = new Map<string, HeldLaunch>(
        all
          .filter(item => live(item[1]) || newest.has(item))
          .map(([ferretId, { launch, state, prompt }]) => [
            ferretId,
            { ferretId, launch, state, ...(prompt === undefined ? {} : { prompt }) },
          ]),
      );
      for (const start of coming)
        if ((told.get(start.ferretId)?.launch ?? 0) < start.launch)
          told.set(start.ferretId, { ...start, state: 'starting' });
      return { ledger, launches: [...told.values()] };
    },
  };
}
