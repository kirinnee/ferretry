/**
 * A FERRET ON ANOTHER MACHINE, placed, followed and ended (FT-24 part b). The daemon writes the record, sends the host
 * named choices only, and reads what the host holds. It never sends a command, and it never starts anything twice:
 *
 *   - a person's start only. An agent that could start here would run code on another computer;
 *   - no answer leaves the ferret `starting`. Nothing is sent again: what the host holds is looked at until it says;
 *   - "the host does not list it" means it ended only when the SAME launch ledger answers. Another ledger (the machine's
 *     state was replaced) cannot say, so nothing is changed.
 *
 * The record names the folder (`machineFolder`) and has no `folder`: nothing on this machine may read one.
 */
import { auditKind, type AuditDraft } from '@ferretry/core-gate/contract';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  type FerretChangedPayload,
  type FerretDetails,
  type FerretEndCause,
  type FerretId,
  type FerretRecord,
  type FerretState,
  type HarnessKey,
  type LaunchOrigin,
  START_EXPLAINED_MAX,
  type StartFailure,
  type StartRequest,
  type TailHostId,
} from '../../../contract/index.ts';
import { type HostHeld, type HostStartRequest, HostStartRequestSchema } from '../../../contract/tail/start-wire.ts';
import { type CauseLedger, startActorOf } from '../ferrets/causes.ts';
import type { SerialExecutor } from '../ports.ts';
import type { HostBus } from './host-bus.ts';
import type { RemoteFerrets, RemoteOutcome } from './remote.ts';

const STARTED = auditKind('ferret.linked-start');
const STOPPED = auditKind('ferret.linked-stop');

/** What every ferret on a linked machine is told: it has none of what this daemon would offer it. */
/** Every ferret on a linked machine has one launch: a resume or restart there is not built. */
const LINKED_LAUNCH = 1;

export const LINKED_INSTRUCTIONS =
  "You are running on a linked machine: another computer of your owner's, not the one the Ferretry daemon runs on. " +
  'You have no `fy` command, no Ferretry tools and no MCP servers here. Work in this folder, and say in your reply when you are done or blocked.';

const PROMPT_NOTICE = {
  'not-typed': 'its first message was NOT typed: it is waiting at an empty prompt on that machine',
  unknown: 'its first message may or may not have been typed: look on that machine before sending it again',
} as const;
/**
 * What a host says about its OWN ferrets (that one runs, that one ended) cannot be confirmed from here: a machine that is
 * compromised can say anything of what it runs. So a state that came from the host's word is shown as its word.
 */
const REPORTED = (host: string): string => `reported by machine ${host}, and not confirmed here`;
const UNANSWERED = 'that machine has not said yet whether it started; it is being asked, and nothing is started twice';
const REPLACED =
  "that machine's records were replaced, so it cannot say whether this ferret still runs; remove the machine to clear it";

/** How often what a linked host holds is looked at while it is up. */
const LOOK_MS = 10_000;

/** The service's own writers, lent: a ferret on a linked machine is written by nothing else. */
export interface MachineSeat {
  readonly serial: Pick<SerialExecutor, 'run'>;
  readonly ports: {
    readonly newId: () => FerretId;
    readonly now: () => string;
    readonly causes?: Pick<CauseLedger, 'begin'>;
  };
  readonly claim: (ferret: FerretId, request: StartRequest) => Promise<Result<string, StartFailure>>;
  readonly write: (
    record: FerretRecord,
    previous: FerretState | undefined,
    change: FerretChangedPayload['change'],
  ) => Promise<void>;
  readonly settle: (
    record: FerretRecord,
    state: FerretState,
    change: FerretChangedPayload['change'],
    cause?: FerretEndCause,
  ) => Promise<void>;
  readonly keep: (ferret: FerretId, details: FerretDetails) => Promise<void>;
}

export interface MachineFerretsDeps {
  readonly seat: MachineSeat;
  readonly bus: Pick<HostBus, 'start' | 'held'>;
  readonly stop: RemoteFerrets['stop'];
  /** Whether the link to this host is up now. */
  readonly up: (host: TailHostId) => boolean;
  /** Makes the host's reachability known although no ferret names it yet (`RemoteFerrets.ensure`). */
  readonly ensure: (host: TailHostId) => Promise<void>;
  readonly records: {
    readonly get: (ferret: FerretId) => FerretRecord | undefined;
    /** Every record that names a machine. */
    readonly linked: () => readonly FerretRecord[];
    readonly detailsOf: (ferret: FerretId) => FerretDetails | undefined;
  };
  readonly clock: Pick<Clock, 'every'>;
  /** A fresh conversation id for a new harness session. */
  readonly conversationId: () => string;
  readonly audit: (draft: AuditDraft) => Promise<void>;
  readonly say: (line: string) => void;
}

export interface MachineFerrets {
  /** `reserved`: the id the start gate reserved for this request id; the ferret is made under it, so a retry finds it. */
  start(request: StartRequest, origin: LaunchOrigin, reserved?: FerretId): Promise<Result<FerretId, StartFailure>>;
  /** Stops it there. `done` also when the same ledger shows that nothing of it runs. */
  end(record: FerretRecord, how: 'polite' | 'now'): Promise<RemoteOutcome>;
  /** Brings the records of this machine up to what it holds. */
  look(host: TailHostId): Promise<void>;
  /** The machine was revoked: it will never answer, so its ferrets are settled here. */
  removed(host: TailHostId): Promise<void>;
  /**
   * Looks at every up machine with a ferret not yet ended, every ten seconds. Armed only while there is one: a daemon with
   * no ferret on another machine has no timer. Call it when records are loaded; a start calls it itself.
   */
  watch(): void;
  close(): void;
}

const refused = (reason: string): Result<never, StartFailure> => err({ code: 'refused', reason });
const explained = (sentence: string) => sentence.slice(0, START_EXPLAINED_MAX);

/** What a start on another machine cannot carry, by the name a person would know; `undefined` when it carries none. */
function cannotTake(request: StartRequest): string | undefined {
  const { title: _title, model: _model, effort: _effort, mode: _mode, ...others } = request.options ?? {};
  const named = Object.entries({
    parent: request.parent,
    pack: request.pack,
    runtime: request.runtime,
    login: request.login,
    'work folder': request.workFolder,
    'past conversation': request.harnessConversation ?? request.relocated ?? request.conversationSource,
    ...others,
  }).find(([, value]) => value !== undefined);
  return named?.[0];
}

export function createMachineFerrets(deps: MachineFerretsDeps): MachineFerrets {
  const { seat } = deps;
  /** Starts this process has not heard the end of: what the host holds says nothing about them yet. */
  const inFlight = new Set<FerretId>();
  const looking = new Set<TailHostId>();
  let timer: Cancel | undefined;

  const record = async (
    event: AuditDraft['event'],
    ferret: FerretRecord,
    outcome: AuditDraft['outcome'],
  ): Promise<void> => {
    await deps
      .audit({
        event,
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: ferret.id,
        outcome,
        detail: {
          machine: ferret.machine as string,
          harness: ferret.harness,
          folder: ferret.machineFolder as string,
        },
      })
      .catch(() => deps.say(`remote: ferret ${ferret.id}: the audit row could not be written`));
  };

  const notice = async (ferret: FerretId, sentence: string | undefined): Promise<void> => {
    const { notice: _before, ...details } = deps.records.detailsOf(ferret) ?? {};
    await seat.keep(ferret, { ...details, ...(sentence === undefined ? {} : { notice: sentence }) });
  };

  const running = async (current: FerretRecord, prompt: 'not-typed' | 'unknown' | undefined): Promise<void> => {
    const word = REPORTED(current.machine as string);
    await notice(current.id, prompt === undefined ? word : `${PROMPT_NOTICE[prompt]} (${word})`);
    await seat.write({ ...current, state: 'working', stateAt: seat.ports.now() as never }, current.state, 'state');
  };

  const ended = async (current: FerretRecord, why: string): Promise<void> => {
    const kind = current.state === 'starting' ? 'start_failed' : 'terminal_gone';
    await seat.settle(current, 'stopped', 'stopped', { kind, explained: explained(why) });
  };

  /** The end of a ferret on the host's own word: said as its word. */
  const reportedEnd = async (current: FerretRecord, why: string): Promise<void> =>
    await ended(current, `${why} (${REPORTED(current.machine as string)})`);

  /** Applies `work` to the record as it is now, on the ferret's own lane; nothing to do once it has ended. */
  const onRecord = async (ferret: FerretId, work: (current: FerretRecord) => Promise<void>): Promise<void> => {
    await seat.serial.run(ferret, async () => {
      const current = deps.records.get(ferret);
      if (current !== undefined && current.state !== 'stopped') await work(current);
    });
  };

  const place = async (
    request: StartRequest,
    host: TailHostId,
    held: HostHeld & { ledger: string },
    reserved: FerretId | undefined,
  ) => {
    const id = reserved ?? seat.ports.newId();
    if (deps.records.get(id) !== undefined) return refused('that start was already made; nothing was started again');
    const conversation = deps.conversationId();
    const { model, effort, mode = 'auto' } = request.options ?? {};
    // Built and parsed BEFORE anything is written: what that machine would not take is refused here.
    const wire = HostStartRequestSchema.safeParse({
      ferretId: id,
      ledger: held.ledger,
      launch: LINKED_LAUNCH,
      harness: request.harness ?? 'claude-code',
      login: 'host',
      folder: request.folder,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      mode,
      instructions: LINKED_INSTRUCTIONS,
      ...(request.prompt === undefined || request.prompt === '' ? {} : { prompt: request.prompt }),
      conversation: { kind: 'new', id: conversation },
    });
    if (!wire.success)
      return refused(
        `that machine cannot take this ${wire.error.issues[0]?.path.join('.') || 'request'}; nothing was started`,
      );
    const named = await seat.claim(id, request);
    if (!named.ok) return named;
    const at = seat.ports.now() as never;
    const born: FerretRecord = {
      format: 1,
      id,
      name: named.value,
      role: request.role ?? 'lead',
      mode,
      birth: 'person',
      harness: wire.data.harness as HarnessKey,
      runner: 'tmux',
      machine: host,
      machineFolder: wire.data.folder,
      machineLedger: held.ledger,
      harnessConversation: conversation,
      state: 'starting',
      createdAt: at,
      stateAt: at,
    };
    return ok({ born, wire: wire.data });
  };

  const send = async (request: StartRequest, born: FerretRecord, wire: HostStartRequest) => {
    const host = born.machine as TailHostId;
    const title = request.options?.title;
    let sent!: ReturnType<HostBus['start']>;
    // Sent from inside the lane, so a stop that was waiting for it goes out after it, never before.
    await seat.serial.run(born.id, async () => {
      const no = await seat.ports.causes?.begin(born.id, 'start', startActorOf(request), `started by ${request.by}`);
      if (no !== undefined) throw new Error(no);
      await seat.write(born, undefined, 'started');
      await seat.keep(born.id, {
        options: {
          mode: wire.mode,
          ...(wire.model === undefined ? {} : { model: wire.model }),
          ...(wire.effort === undefined ? {} : { effort: wire.effort }),
        },
        ...(title === undefined ? {} : { title, titleSource: 'owner' as const }),
      });
      sent = deps.bus.start(host, wire);
      sent.catch(() => undefined); // read below
    });
    return await sent.catch(() => ({ answer: 'unknown' as const }));
  };

  const start: MachineFerrets['start'] = async (request, origin, reserved) => {
    if (request.by !== 'owner' || origin.kind !== 'person')
      return refused('only a person can start a ferret on another machine');
    const not = cannotTake(request);
    if (not !== undefined) return refused(`a ferret on another machine cannot take a ${not}; nothing was started`);
    const host = request.machine as TailHostId;
    await deps.ensure(host);
    if (!deps.up(host)) return refused('that machine is not reachable now; nothing was started');
    const held = await deps.bus.held(host);
    if (held?.ledger === undefined || held.ledger === null)
      return refused('that machine cannot say what it already runs; nothing was started');
    const placed = await place(request, host, { ...held, ledger: held.ledger }, reserved);
    if (!placed.ok) return placed;
    const { born, wire } = placed.value;
    inFlight.add(born.id);
    try {
      const answer = await send(request, born, wire);
      arm();
      const no =
        answer.answer === 'refused'
          ? answer.reason
          : answer.answer === 'not-available'
            ? 'that machine cannot run ferrets'
            : undefined;
      await record(STARTED, born, no !== undefined ? 'refused' : answer.answer === 'unknown' ? 'failed' : 'succeeded');
      // A stop that came meanwhile stands: a late answer never brings a ferret back.
      await onRecord(born.id, async current => {
        if (current.state !== 'starting') return;
        if (answer.answer === 'running') await running(current, answer.prompt);
        else if (answer.answer === 'unknown') await notice(current.id, UNANSWERED);
        else if (no !== undefined) await reportedEnd(current, no);
        else await reportedEnd(current, 'it had already ended on that machine');
      });
      return no === undefined ? ok(born.id) : refused(no);
    } finally {
      inFlight.delete(born.id);
    }
  };

  const arm = (): void => {
    const unended = () => deps.records.linked().filter(each => each.state !== 'stopped');
    if (timer !== undefined || unended().length === 0) return;
    timer = deps.clock.every(milliseconds(LOOK_MS), () => {
      const hosts = new Set(unended().map(each => each.machine as TailHostId));
      if (hosts.size === 0) {
        timer?.();
        timer = undefined;
        return;
      }
      for (const host of hosts)
        if (deps.up(host))
          void look(host).catch(() => deps.say(`remote: host ${host}: its ferrets could not be brought up to date`));
    });
  };

  const look: MachineFerrets['look'] = async host => {
    if (looking.has(host)) return;
    looking.add(host);
    try {
      // Taken BEFORE the host is asked: a ferret placed, or a start answered, after that is not in the host's answer.
      const asked = deps.records
        .linked()
        .filter(each => each.machine === host && each.state !== 'stopped' && !inFlight.has(each.id))
        .map(each => each.id);
      if (asked.length === 0) return;
      const held = await deps.bus.held(host);
      if (held?.launches === undefined || held.launches === null) return;
      for (const ferret of asked)
        await onRecord(ferret, async current => {
          const entry = held.launches?.find(each => each.ferretId === ferret && each.launch === LINKED_LAUNCH);
          if (entry === undefined) {
            if (held.ledger === current.machineLedger)
              await reportedEnd(current, 'it is no longer running on that machine');
            return;
          }
          if (entry.state === 'running' && current.state === 'starting') await running(current, entry.prompt);
          if (entry.state === 'stopped') await reportedEnd(current, 'it ended on that machine');
          if (entry.state === 'failed') await reportedEnd(current, 'it did not start on that machine');
        });
    } finally {
      looking.delete(host);
    }
  };

  return {
    start,
    look,
    end: async (current, how) => {
      if (current.machineLedger === undefined) return { outcome: 'refused', reason: REPLACED };
      let outcome = await deps.stop(current.id, how, { ledger: current.machineLedger, launch: LINKED_LAUNCH });
      if (outcome.outcome === 'refused') {
        // A start that never reached the machine is refused as unknown there: the same ledger shows nothing runs.
        const held = await deps.bus.held(current.machine as TailHostId);
        const live = held?.launches?.some(
          each => each.ferretId === current.id && (each.state === 'starting' || each.state === 'running'),
        );
        if (held?.launches != null && live === false) {
          if (held.ledger === current.machineLedger) outcome = { outcome: 'done' };
          else outcome = { outcome: 'refused', reason: REPLACED };
        }
      }
      await record(STOPPED, current, outcome.outcome === 'done' ? 'succeeded' : 'failed');
      return outcome;
    },
    removed: async host => {
      for (const { id } of deps.records.linked().filter(each => each.machine === host && each.state !== 'stopped'))
        await onRecord(id, async current => {
          await ended(current, 'its machine was removed; it may run there until that machine next reaches this daemon');
        });
    },
    watch: arm,
    close: () => {
      timer?.();
      timer = undefined;
    },
  };
}
