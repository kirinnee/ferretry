import type { Clock, FerretId } from '@ferretry/kernel/contract';
import type { HeldPipesApi } from '@ferretry/plugin-terminals/contract';
import type { RunnerHandle, RunningFerret } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import type { AcpRecord, AcpRun, RunJournal, RunJournals } from '../contract/index.ts';
import type { HeldLine, RunSteps } from './adapters/held-agent.ts';
import type { TranscriptFiles } from './adapters/transcripts.ts';
import { FRESH_VIEW } from './lib/session.ts';
import type { AskDesk } from './lib/ask-desk.ts';
import { scrubber } from './lib/scrub.ts';
import type { Live } from './runner.ts';

/** What the runner needs to hold its agents outside the daemon's life: Terminals' held pipes (optional) and the journals of the runs. */
export interface HeldDeps {
  readonly pipes: () => HeldPipesApi | undefined;
  readonly journals: RunJournals;
  /** How long a join waits for a sign of life after a big prompt (a test shortens it). */
  readonly signWaitMs?: number;
}

/** A prompt this big goes to the pipe in pieces: killed between two, half a line stays there. */
export const BIG_PROMPT_BYTES = 4096;
/** How long a joined agent may show no sign of a prompt the old daemon had open before that is said. */
export const SIGN_WAIT_MS = 30_000;
/** An agent of another format is ended once its output has been still this long, or, with a question open, after the second. */
const OTHER_FORMAT_QUIET_MS = 2_000;
const OTHER_FORMAT_ASK_MS = 10 * 60 * 1000;

/** Fixed words, said in the chat when a held agent had to be ended at the join; no value of any kind is in them. */
export const SAID = {
  unreadable: 'the saved state of this agent could not be read, so it was ended and the conversation is resumed',
  closed: 'the Vault was not open, so this agent was ended and the conversation is resumed',
  torn: 'the conversation file changed while the daemon was away, so this agent was ended and the conversation is resumed',
  erased:
    'what this agent said while the daemon was away was erased unread, so it was ended and the conversation is resumed',
  format: 'this agent was started by another version of Ferretry, so it was ended and the conversation is resumed',
  gone: 'this agent ended while the daemon was away',
  unsure: 'not sure the last message arrived; it was not sent again',
  cut: 'the last message may have been cut off when the daemon stopped, so the agent was ended and the conversation is resumed',
  reasons: {
    'too-much-unread': 'the agent was ended by its holder: more of its output was left unread than may be kept',
    'nobody-came': 'the agent was ended by its holder: no daemon came for it for a day',
  },
} as const;

/** The ferret in a handle `acp:<ferret>:<pid>:<start>`; undefined for anything else. */
export function ferretOfHandle(handle: string): FerretId | undefined {
  if (!handle.startsWith('acp:')) return undefined;
  const last = handle.lastIndexOf(':');
  const before = last < 0 ? -1 : handle.lastIndexOf(':', last - 1);
  return before <= 4 ? undefined : (handle.slice(4, before) as FerretId);
}

/** The run without its open prompt (the optional member goes, it is not set to undefined). */
export const withoutPrompt = (run: AcpRun): AcpRun => {
  const { prompt: _open, ...rest } = run;
  return rest;
};

/**
 * Ends exactly the agent a ferret's newest held generation names, proved by the holder (pid and start mark, then its group).
 * `ended`: gone now. `none`: there is none. `stuck`: it could not be proved gone, so nothing may be started beside it.
 */
export async function endExact(pipes: HeldPipesApi | undefined, ferret: FerretId): Promise<'ended' | 'none' | 'stuck'> {
  if (pipes === undefined) return 'stuck';
  const found = await pipes.reattach(ferret, 'start').catch(() => undefined);
  if (found === undefined || !found.ok) return 'stuck';
  const target = found.value;
  if (target === undefined) return 'none';
  if (target.kind === 'erased') return 'stuck';
  const stopped = await target.stop().catch(() => undefined);
  return stopped?.ok === true ? 'ended' : 'stuck';
}

/** The ports the ends below need; the runner's own deps hold all of them. */
export interface EndDeps {
  readonly clock: Clock;
  readonly transcripts: TranscriptFiles;
  readonly held?: HeldDeps | undefined;
}

const errorRecord = (clock: Clock, message: string): AcpRecord => ({ v: 1, at: clock.now(), kind: 'error', message });

/** No run could be opened: exactly this ferret's agent is ended (proved), and the chat says why. `stuck`: it could not be proved gone. */
export async function endBlind(deps: EndDeps, ferret: FerretId, said: string): Promise<'ended' | 'stuck'> {
  if ((await endExact(deps.held?.pipes(), ferret)) === 'stuck') return 'stuck';
  await deps.held?.journals.forget(ferret).catch(() => undefined);
  const name = await deps.transcripts.latest(ferret).catch(() => undefined);
  if (name !== undefined) await deps.transcripts.append(name, [errorRecord(deps.clock, said)]).catch(() => undefined);
  return 'ended';
}

/** The run is over: the chat says why (one commit), then the run goes. `stop`: exactly this agent is ended first, proved. */
export async function endThen(
  deps: EndDeps,
  ferret: FerretId,
  journal: RunJournal,
  said: string,
  stop: boolean,
): Promise<'ended' | 'stuck'> {
  if (stop && (await endExact(deps.held?.pipes(), ferret)) === 'stuck') return 'stuck';
  await journal.commit([errorRecord(deps.clock, said)], run => run).catch(() => undefined);
  await journal.end().catch(() => undefined);
  return 'ended';
}

/** An agent of another format: nothing is sent; once it is quiet (or, with a question open, after ten minutes) it is ended. */
export async function otherFormat(deps: EndDeps, ferret: FerretId, journal: RunJournal): Promise<'ended' | 'stuck'> {
  const { clock } = deps;
  const began = clock.nowMs();
  for (;;) {
    const again = await deps.held
      ?.pipes()
      ?.reattach(ferret, 'start')
      .catch(() => undefined);
    const now = again === undefined || !again.ok ? undefined : again.value;
    if (now === undefined || now.kind !== 'other-format') break;
    const quiet = now.outputChangedAt === undefined || clock.nowMs() - now.outputChangedAt >= OTHER_FORMAT_QUIET_MS;
    if (journal.run.asks.length > 0 ? clock.nowMs() - began >= OTHER_FORMAT_ASK_MS : quiet) break;
    await clock.sleep(milliseconds(1_000));
  }
  return await endThen(deps, ferret, journal, SAID.format, true);
}

/** A live agent as its run file says it was: who it is as before, the mode NOT from the file (it is asked of the harness at each question). */
export function liveOfRun(
  run: AcpRun,
  steps: RunSteps,
  secrets: readonly string[],
  correlateTool: (id: string) => string,
  seen: number,
  desk: AskDesk,
): Live {
  let end: () => void = () => undefined;
  return {
    ferret: run.transcript.split('.')[0] as FerretId,
    handle: run.handle as RunnerHandle,
    startedAt: run.startedAt as RunningFerret['startedAt'],
    harness: run.harness,
    permissions: 'ask',
    fromRun: true,
    child: undefined,
    keeper: undefined,
    steps,
    mergeFrom: undefined,
    sign: false,
    sessionId: run.sessionId,
    transcript: run.transcript,
    view: run.prompt === undefined ? FRESH_VIEW : { ...FRESH_VIEW, phase: 'busy' },
    extensionsInFlight: 0,
    desk,
    scrub: scrubber(secrets),
    correlateTool,
    queue: [...run.queue],
    heldIds: [],
    leavingId: undefined,
    ending: false,
    refused: undefined,
    told: false,
    sending: undefined,
    replaying: false,
    replayed: 0,
    starting: false,
    seen,
    warnedBackwards: false,
    exit: undefined,
    prompting: undefined,
    // After a join nobody knows the agent's models any more (the run file keeps none): a change of the model then goes the way over Restart.
    models: undefined,
    configuring: false,
    delivering: false,
    ended: new Promise<void>(resolve => {
      end = resolve;
    }),
    end: () => end(),
  };
}

/** The prompts that wait, together: what the run file may hold of them (more is `busy`, as with a full queue). */
const MAX_QUEUE_BYTES = 4 * 1024 * 1024;

/** Whether `text` fits behind the prompts already waiting. */
export const queueHasRoom = (queue: readonly string[], text: string): boolean =>
  queue.reduce((sum, waiting) => sum + Buffer.byteLength(waiting), Buffer.byteLength(text)) <= MAX_QUEUE_BYTES;

/** What the run file's schema takes of an agent's names; a longer one runs the old way (a run that cannot be saved is never begun). */
export const runFits = (run: AcpRun): boolean =>
  run.handle.length <= 300 && run.sessionId.length <= 300 && run.transcript.length <= 300 && run.harness.length <= 200;

/** The journals once the Vault's sealed documents are there (it may be built after this plugin); until then no run is kept or opened. */
export class LazyJournals implements RunJournals {
  constructor(private readonly make: () => RunJournals | undefined) {}

  async create(run: AcpRun, secrets: readonly string[]): Promise<RunJournal | 'unavailable'> {
    return (await this.make()?.create(run, secrets)) ?? 'unavailable';
  }

  async open(ferret: FerretId): ReturnType<RunJournals['open']> {
    return (await this.make()?.open(ferret)) ?? { kind: 'closed' };
  }

  async list(): Promise<readonly FerretId[]> {
    return (await this.make()?.list()) ?? [];
  }

  async forget(ferret: FerretId): Promise<void> {
    await this.make()?.forget(ferret);
  }
}

/** The disk the holder's output takes is given back in batches of about this much, and at rest (only up to what is settled). */
const ERASE_EVERY_BYTES = 1024 * 1024;

/** The updates that are the agent at work: only these are a sign that it has read a prompt (the rest it says by itself, at any time). */
export const WORK_UPDATES: ReadonlySet<string> = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
]);

/** The place behind a line: the start of the block still being merged, else its end (one rule for the line's commit and a question's). */
export function placeBehind(live: Live, line: HeldLine): number {
  const merging = live.view.merging;
  if (merging === undefined) live.mergeFrom = undefined;
  else if (live.mergeFrom?.block !== merging.started) live.mergeFrom = { block: merging.started, at: line.start };
  return live.mergeFrom?.at ?? line.end;
}

/** Gives the disk back for what the chat file holds already: about every 1 MB, and at rest, only up to the settled place. */
export function giveBack(live: Live, erased: WeakMap<Live, number>): void {
  const place = live.steps?.run?.place;
  const journal = live.steps?.journal;
  const keeper = live.keeper;
  if (place === undefined || journal === undefined || keeper === undefined) return;
  const from = erased.get(live) ?? 0;
  if (place - from < (live.view.phase === 'busy' ? ERASE_EVERY_BYTES : 1)) return;
  erased.set(live, place);
  void journal
    .settled()
    .then(async settled => await keeper.erase(Math.min(settled, place)))
    .then(result => {
      if (!result.ok) erased.set(live, from);
    })
    .catch(() => erased.set(live, from));
}

/** The place saved with a desk commit never goes back: a tap chained behind a question's own commit runs before the reader has moved on. */
export const placeNotBack = (saved: number, place: number | undefined): number =>
  place === undefined ? saved : Math.max(saved, place);

/**
 * The place a commit of the question desk carries. By what the line in hand is, not by who commits: a commit made for the line itself
 * (`own`: the request, a word of its tool) goes with the place behind it; a commit from outside (a tap, a Stop) while a QUESTION is in
 * hand goes with the end of the last line handled whole, so the question that has no card yet is read again; while another line is in
 * hand it is that line's place; with no line in hand the place moves to the end of the last line once no text is left merging.
 */
export function placeForDesk(live: Live, own: boolean): number | undefined {
  const keeper = live.keeper;
  if (keeper === undefined) return undefined;
  const current = keeper.current;
  if (current !== undefined) {
    if (own) return placeBehind(live, current);
    if (!keeper.currentRequest) return placeBehind(live, current);
  }
  // A question in hand (from outside) or no line in hand: the end of the last line handled whole once no text is left merging, else as it was.
  return live.view.merging === undefined ? keeper.readTo : undefined;
}
