import { createHash, randomUUID } from 'node:crypto';
import type { Log, RootHandle, RootsPort } from '@ferretry/kernel/contract';
import { fileDoor } from '../../contract/file-door.ts';
import { FERRET_READABLE_FOLDERS, FERRET_SESSIONS_ROOT } from '../../contract/sessions-root.ts';
import type { FerretTurnAuthor, FerretTurnWritten } from '../../contract/port.ts';
import { type Duration, type Instant, milliseconds } from '@ferretry/std';
import { FileSessionEffectLedger } from '../adapters/session/effects/file-session-effect-ledger.ts';
import {
  FileSessionEnvironmentStore,
  FileSessionTaskStore,
  StorageSessionCapabilityHashStore,
} from '../adapters/session/lifecycle/index.ts';
import { OwnFolder } from '../adapters/session/sessions-root.ts';
import {
  type RegisteredAncestor,
  StorageSessionAncestry,
} from '../adapters/session/provenance/storage-session-ancestry.ts';
import { StorageSessionProvenanceStore } from '../adapters/session/provenance/storage-session-provenance-store.ts';
import { InMemoryLaunchGate } from '../adapters/session/resume/in-memory-launch-gate.ts';
import { FileResumeTurnStore } from '../adapters/session/resume/file-resume-turn-store.ts';
import { StorageResumeRepository } from '../adapters/session/resume/storage-resume-repository.ts';
import type { DaemonStorage } from '../adapters/storage/session-storage.ts';
import { KeyedSerialExecutor } from '../adapters/storage/keyed-serial-executor.ts';
import type { SessionExitRead } from '../lib/ferrets/ended-between-turns.ts';
import type { FerretSessionPort, OpeningFile, ReviveTurn, ReviveTurnRequest } from '../lib/ferrets/service.ts';
import { type SessionDocumentSeed, sessionDocument, sessionStateDocument } from '../lib/ferrets/session-document.ts';
import {
  assignedTaskDocument,
  promptOfAssignedTask,
  queuedPayloadFile,
  turnFileInstruction,
} from '../lib/protocol/turn-handoff.ts';

import type { SessionEffectKey } from '../lib/session/effects/types.ts';
import { defaultSessionResumeSettings } from '../lib/session/resume/settings.ts';
import { resumeTurnDocument, resumeTurnInstruction } from '../lib/session/resume/policy.ts';
import type { ClockPort } from '../lib/ports.ts';
import type { SessionCutOffMark } from '../lib/tokens/cut-off-mark.ts';

import { type SessionId, parseSessionId, tryParseSessionId } from '../lib/session-id.ts';

import type { SessionEnvironmentStore } from '../lib/session/lifecycle/index.ts';
import { SessionProvenanceRecorder, type SessionAncestry } from '../lib/session/provenance/recorder.ts';
import { resolveWardenLineage } from '../lib/session/provenance/lineage.ts';
import { SessionProvenanceStamper } from '../lib/session/provenance/stamper.ts';
import type { SessionSpawnRequest } from '../lib/session/provenance/types.ts';
import { SessionConfigSchema, SessionStateSchema } from '../lib/protocol/session.ts';
import { currentLaunchFast } from '../lib/session/launch/index.ts';
import { launchFacts } from '../lib/ferrets/launch-facts.ts';
import { clearedByClock } from '../lib/session/signal/wait-clearing.ts';
import { markedHealth } from '../lib/ferrets/health-mark.ts';
import { endedDocument, restoredDocument } from '../lib/ferrets/login-ended.ts';
import { MEDIA_FOLDER, QUESTION_ASKED_FILE } from '../lib/ferrets/session-stores/pane-files.ts';
import { repointedSessionConfig, sessionRuntimeFacts } from '../lib/ferrets/runtime-repoint.ts';

/** The id a lineage question about a ferret that does not exist yet carries; it names no real session. */
const UNSTARTED_FERRET = '(not started)';

/**
 * The one initial turn a start may type, keyed beneath the ferret it acts on: today's lifecycle `firstTurnEffect`, word
 * for word (`turn-1`, fingerprinted by the SHA-256 of the assigned task document).
 */
function firstTurnEffect(
  id: SessionId,
  prompt: string,
): { readonly key: SessionEffectKey; readonly fingerprint: string } {
  return {
    key: { sessionId: id, effectId: 'turn-1' },
    fingerprint: createHash('sha256').update(assignedTaskDocument(prompt), 'utf8').digest('hex'),
  };
}

/** Written when a resume went past a first turn that was never typed: that turn's own effect says whether it was sent since. */
const firstTurnLeftKey = (id: SessionId): SessionEffectKey => ({ sessionId: id, effectId: 'turn-1-left' });

/** What the ferret's private session files are built from. */
export interface SessionFilesDeps {
  /** The kernel's roots; `sessions` is the one root these files may sit on. */
  readonly roots: Pick<RootsPort, 'root'>;
  readonly storage: DaemonStorage;
  readonly clock: ClockPort;
  /** The kernel's sleep, for the launch gate's poll. */
  readonly sleep: (delay: Duration) => Promise<void>;
  /**
   * Every ferret the registry holds, as it was ASKED to be. Lineage reads each one's session document strictly and
   * takes the label, parent and stamp from there; this answer is used only for a ferret that has no document yet.
   */
  readonly fleet: () => readonly RegisteredAncestor[];
  /**
   * The registry's record of a ferret and its start options, which its session document is made from (ruling #31b).
   * `undefined` for a ferret the registry does not hold: no document can be made for it.
   */
  readonly seed?: (ferret: SessionId) => Omit<SessionDocumentSeed, 'turn'> | undefined;
  readonly log: Pick<Log, 'warn'>;
  /** When a model was last picked in Ferretry on this running ferret (`withoutOlderModelReport`). */
  readonly modelPickedAt?: (ferret: string) => string | undefined;
  /** The bytes a writer could still put on the disk of this absolute folder (the kernel's host fact), or `undefined`. */
  readonly diskFreeBytes?: (folder: string) => Promise<number | undefined>;
}

/** The folder of a ferret's own session folder its opening attachments are written to (one of `FERRET_READABLE_FOLDERS`). */
const ATTACHMENTS_FOLDER = 'attachments';

/**
 * Ferrets' per-ferret private session files, all on the internal `sessions` root (`state/ferrets/sessions/<ferret>/`):
 * the environment (the plaintext credential, `environment.json`, `0600`), the assigned task (`turns/turn-001.md`), every
 * revive's numbered turn (`turns/turn-NNN.md`, its author beside it) and completion markers (`{marker}.marker`), and
 * the effect ledger (`effects/`). It is also the ferret's session-document writer (`config.json`, ruling #31b). Every handle is scoped to ONE minted ferret folder, and every store asserts it was
 * handed that root, so none of them can be built on `work` or on any owner's tree.
 *
 * One launch gate and one serial queue for the whole process: a second of either would not see the first one's launches.
 */
/** The journal lines that, standing after a `session.exited`, show the exit was an older death's: the ferret was brought back or stopped since. */
const AFTER_AN_EXIT: ReadonlySet<string> = new Set(['session.resumed', 'session.restarted', 'session.stopped']);

/** The two windows of the journal's end a declared wait is looked for in: the usual one, then (only when it decides nothing) a larger. */
const WAIT_READS: readonly number[] = [64 * 1024, 4 * 1024 * 1024];

export class SessionFiles {
  /** ONE gate, shared by the sends and the exit observer and the interrupted-launch reconciler (the latter
   * through the registry's own record of when a launch began, since FerretsService does not register in it). */
  readonly launchGate: InMemoryLaunchGate;
  /**
   * ONE per-session mutation queue (today's `sessionMutations`): FerretsService's
   * start/stop/resume/revoke (the daemon binds it as `FerretsPorts.serial`), and runtime control share it. GAP(ports-pending:
   * Session adapters): Pack hooks and switches, and answers are not on it yet.
   */
  readonly serial = new KeyedSerialExecutor();
  /** The document's half of the owner's cut-off, for the service: it ORs it with the token directory's (`isCutOff`). */
  readonly cutOffMark: SessionCutOffMark;
  private readonly provenance: StorageSessionProvenanceStore;
  private readonly stamper: SessionProvenanceStamper;
  private readonly recorder: SessionProvenanceRecorder;
  private readonly ancestry: SessionAncestry;
  /** The environment of any ferret, read through its own folder. There is no member that returns it to a caller. */
  readonly environment: SessionEnvironmentStore;
  /** The spawn stamp and the private folder, as a launch asks for them. */
  readonly port: FerretSessionPort & SessionExitRead;
  /** Settles once every held ferret has a session document (`backfill`); a stamp and a carry wait for it. */
  private documented: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SessionFilesDeps) {
    this.launchGate = new InMemoryLaunchGate(async ms => await deps.sleep(milliseconds(ms)));
    const documentHashes = new StorageSessionCapabilityHashStore(deps.storage);
    // The service's view of the document's half only (it writes the directory's half itself): a ferret with no document
    // yet has nothing to mark, so it is skipped, and the directory's own mark holds for it.
    this.cutOffMark = {
      isCutOff: async ferret => await documentHashes.isCutOff(parseSessionId(ferret)),
      cutOff: async ferret => {
        const id = parseSessionId(ferret);
        if ((await deps.storage.readConfig(id)) !== undefined) await documentHashes.cutOff(id);
      },
      restore: async ferret => {
        const id = parseSessionId(ferret);
        if ((await deps.storage.readConfig(id)) !== undefined) await documentHashes.restore(id);
      },
    };
    this.provenance = new StorageSessionProvenanceStore(deps.storage);
    this.stamper = new SessionProvenanceStamper(deps.clock);
    // STRICT, unlike `provenance.read` (which answers "no stamp" for the session's OWN damaged document, as today's
    // recorder does): a damaged or vanished ancestor throws, so a start is refused and a resume writes nothing.
    this.ancestry = new StorageSessionAncestry(deps.storage, deps.fleet, (id, reason) =>
      deps.log.warn(`${reason}: it is skipped, and a start that descends from it is refused`, { ferret: id }),
    );
    this.recorder = new SessionProvenanceRecorder(this.stamper, this.provenance, this.ancestry);
    this.environment = {
      read: async id => await this.environmentStore(id).read(id),
      write: async (id, environment) => await this.environmentStore(id).write(id, environment),
    };
    this.port = {
      fencedHandle: async ferret => {
        const state = await deps.storage.readState(parseSessionId(ferret));
        if (typeof state !== 'object' || state === null || Array.isArray(state)) return undefined;
        const fence = state as { readonly status?: unknown; readonly stopHandle?: unknown };
        return fence.status === 'kill_failed' && typeof fence.stopHandle === 'string' ? fence.stopHandle : undefined;
      },
      recordStop: async (ferret, outcome, reason, handle) => {
        const id = parseSessionId(ferret);
        // A normal stop already follows the registry. Only a confirmed retry clears an earlier failed stop.
        if (outcome === 'confirmed') {
          const current = await deps.storage.readState(id);
          if (
            typeof current !== 'object' ||
            current === null ||
            !('status' in current) ||
            current.status !== 'kill_failed'
          )
            return;
        }
        await deps.storage.updateState(id, current => {
          const state = typeof current === 'object' && current !== null && !Array.isArray(current) ? current : {};
          if (outcome === 'confirmed' && (!('status' in state) || state.status !== 'kill_failed')) return current;
          // A confirmed stop drops the handle the fence kept: it names a pane that is gone.
          const { stopHandle: _gone, ...kept } = state as Record<string, unknown>;
          return {
            ...(outcome === 'confirmed' ? kept : state),
            status: outcome === 'failed' ? 'kill_failed' : 'stopped',
            reason,
            ...(outcome === 'failed' && handle !== undefined ? { stopHandle: handle } : {}),
            ...(outcome === 'confirmed' ? { finishedAt: deps.clock.now() } : {}),
          };
        });
      },
      launchFacts: ferret => launchFacts(this.deps.storage, ferret, this.deps.modelPickedAt),
      prepare: async ferret => await this.prepare(ferret),
      stamp: async request => await this.stampAtStart(request),
      carry: async ferret => await this.carryOnResume(ferret),
      // The same source (the ancestor snapshot of the session documents) and the same rule (`resolveWardenLineage`)
      // the start's stamp uses. A snapshot that throws is not caught: the port refuses on a rejection.
      inWardenLineage: async parent => {
        // As the stamp does: after the backfill, so an indexed ferret with no document yet (the boot window) is not
        // read as a damaged ancestor and a non-warden start refused for it.
        await this.documented.catch(() => undefined);
        return resolveWardenLineage({ id: UNSTARTED_FERRET, parent }, await this.ancestry.snapshot()).wardenLineage;
      },
      readable: async ferret => {
        const own = this.root(parseSessionId(ferret));
        return FERRET_READABLE_FOLDERS.map(folder => {
          const resolved = own.resolve(folder);
          if (!resolved.ok) throw new Error('a hand-off folder of this ferret could not be named');
          return resolved.value;
        });
      },
      // The ferret's own compaction choice (`config.json` `compactAt`): a damaged or absent document says none.
      compactAt: async ferret => {
        const document = await this.deps.storage.readConfig(parseSessionId(ferret)).catch(() => undefined);
        const parsed = SessionConfigSchema.shape.compactAt.safeParse(
          (document as { compactAt?: unknown } | undefined)?.compactAt,
        );
        return parsed.success ? parsed.data : undefined;
      },
      // What the session is ON for fast mode (`currentLaunchFast`): a relaunch asks for it, not for the start's answer.
      launchFast: async ferret => {
        const id = parseSessionId(ferret);
        const config = SessionConfigSchema.safeParse(await this.deps.storage.readConfig(id).catch(() => undefined));
        const state = SessionStateSchema.safeParse(await this.deps.storage.readState(id).catch(() => undefined));
        return config.success && state.success ? currentLaunchFast(config.data, state.data) : undefined;
      },
      // Records (or drops) the ferret's own choice: the one field changes, every other keeps its value, and the storage
      // writes the document atomically. A missing or damaged config is refused by the storage, never rebuilt from nothing.
      setCompactAt: async (ferret, value) => {
        await this.deps.storage.updateConfig(parseSessionId(ferret), current => {
          const { compactAt: _previous, ...kept } = current as Readonly<Record<string, unknown>>;
          return value === undefined ? kept : { ...kept, compactAt: value };
        });
      },
      // The Warden's stalled mark: `health` alone, decided on what the locked read-modify-write reads.
      markStalled: async (ferret, stalled) => {
        let changed = false;
        await this.deps.storage.updateState(parseSessionId(ferret), current => {
          const next = markedHealth(current, stalled);
          changed = next !== undefined;
          return next ?? current;
        });
        return changed;
      },
      // Logins' mark: the `login_ended` status alone, decided on what the locked read-modify-write reads.
      markLogin: async (ferret, mark) => {
        let changed = false;
        await this.deps.storage.updateState(parseSessionId(ferret), current => {
          const next = mark === 'ended' ? endedDocument(current) : restoredDocument(current);
          changed = next !== undefined;
          return next ?? current;
        });
        return changed;
      },
      runtimeFacts: async ferret => sessionRuntimeFacts(await this.deps.storage.readConfig(parseSessionId(ferret))),
      // A rename's re-point (v4's `renameSessions`): read first, outside the lock, so a config that does not name the old
      // runtime is never rewritten; the write is the storage's locked read-modify-write and re-checks what it reads.
      repointRuntime: async (ferret, rename) => {
        const id = parseSessionId(ferret);
        if (repointedSessionConfig(await this.deps.storage.readConfig(id), rename) === undefined) return false;
        await this.deps.storage.updateConfig(id, current => repointedSessionConfig(current, rename) ?? current);
        return true;
      },
      askedQuestion: async ferret => await this.readAskedQuestion(parseSessionId(ferret)),
      assign: async (ferret, prompt) => {
        const id = parseSessionId(ferret);
        return turnFileInstruction(await this.taskStore(id).writeAssignedTask(id, assignedTaskDocument(prompt)));
      },
      firstTurnRecovery: async ferret => {
        const id = parseSessionId(ferret);
        const turns = await this.turnStore(id).list(id, { strict: true });
        // A STRICT read: a later turn or an author record that cannot be read refuses recovery (the caller skips on any error)
        // rather than being taken for "no later turn". Only the start's own assigned task: turn one, written by no author, with no later turn after it (a later turn
        // is a revive or a send that ran, and a person's turn one is never the start's task).
        const first = turns.find(document => document.turn === 1);
        const prompt =
          first === undefined || first.by !== undefined || turns.length !== 1
            ? undefined
            : promptOfAssignedTask(first.text);
        if (prompt === undefined) return undefined;
        const { key, fingerprint } = firstTurnEffect(id, prompt);
        const standing = await this.effectLedger(id).inspect(key, fingerprint);
        return { standing, prompt, instruction: turnFileInstruction(this.taskStore(id).file(id)) };
      },
      leaveFirstTurn: async (ferret, prompt) => {
        const id = parseSessionId(ferret);
        const { fingerprint } = firstTurnEffect(id, prompt);
        const key = firstTurnLeftKey(id);
        await this.effectLedger(id).begin(key, fingerprint, this.deps.clock.now());
        await this.effectLedger(id).settle(key, fingerprint, this.deps.clock.now());
      },
      firstTurnLeft: async ferret => {
        const id = parseSessionId(ferret);
        // One look for a file that is not there, for every ferret but the few that left one: no turn is read for them.
        if ((await this.effectLedger(id).inspect(firstTurnLeftKey(id), '')) === 'unclaimed') return undefined;
        const first = (await this.turnStore(id).list(id, { strict: true })).find(document => document.turn === 1);
        const prompt = first === undefined || first.by !== undefined ? undefined : promptOfAssignedTask(first.text);
        if (prompt === undefined) return undefined;
        const { key, fingerprint } = firstTurnEffect(id, prompt);
        const standing = await this.effectLedger(id).inspect(key, fingerprint);
        return { standing, prompt, instruction: turnFileInstruction(this.taskStore(id).file(id)) };
      },
      admitFirstTurn: async (ferret, prompt) => {
        const id = parseSessionId(ferret);
        const { key, fingerprint } = firstTurnEffect(id, prompt);
        return await this.effectLedger(id).begin(key, fingerprint, this.deps.clock.now());
      },
      settleFirstTurn: async (ferret, prompt) => {
        const id = parseSessionId(ferret);
        const { key, fingerprint } = firstTurnEffect(id, prompt);
        await this.effectLedger(id).settle(key, fingerprint, this.deps.clock.now());
      },
      revive: async (ferret, request) => await this.revive(parseSessionId(ferret), request),
      exitedFrom: async ferret => await this.exitedFrom(parseSessionId(ferret)),
      resumedAt: async ferret => await this.resumedAt(parseSessionId(ferret)),
      waitingAtEnd: async ferret => await this.waitingAtEnd(parseSessionId(ferret)),
      turns: async (ferret, options) => {
        const id = parseSessionId(ferret);
        return await this.turnStore(id).list(id, options);
      },
      queued: async (ferret, payload, sendId) => await this.writeQueued(parseSessionId(ferret), payload, sendId),
      readQueued: async (ferret, sendId) => await this.readQueued(parseSessionId(ferret), sendId),
      writeTurn: async (ferret, document, by) => await this.writeSendTurn(parseSessionId(ferret), document, by),
      clearMarkers: async ferret => await this.turnStore(parseSessionId(ferret)).clearMarkers(parseSessionId(ferret)),
      attachmentsFolder: async ferret => {
        const named = this.root(parseSessionId(ferret)).resolve(ATTACHMENTS_FOLDER);
        if (!named.ok) throw new Error('the attachments folder of this ferret could not be named');
        return named.value;
      },
      // The room is read on the ferret's own session folder, which exists while the ferret does.
      fileDoor: async ferret => {
        const id = parseSessionId(ferret);
        const folder = this.root(id).resolve('.');
        if (!folder.ok) throw new Error('the session folder of this ferret could not be named');
        return fileDoor(this.root(id), async () => await this.deps.diskFreeBytes?.(folder.value));
      },
      attachmentFile: async (ferret, attachmentId, filename) => {
        if (!/^[\w-]+$/u.test(attachmentId) || !/^[\w.-]+$/u.test(filename) || filename === '.' || filename === '..')
          return undefined;
        try {
          const root = this.attachmentsRoot(parseSessionId(ferret));
          // A file above 32 MiB lies at `large/<id>/<name>`, one that is smaller at `<id>/<name>`.
          for (const place of [`${attachmentId}/${filename}`, `large/${attachmentId}/${filename}`]) {
            const named = root.resolve(place);
            if (!named.ok) continue;
            // Open through the attachment scope's no-follow descriptor descent, including the leaf.
            const found = await root.readBytes(named.value, 1, { allowTruncated: true }).then(
              () => true,
              () => false,
            );
            if (found) return named.value;
          }
          return undefined;
        } catch {
          return undefined;
        }
      },
      attach: async (ferret, files) => await this.writeAttachments(parseSessionId(ferret), files),
      media: async (ferret, files) => await this.writeMedia(parseSessionId(ferret), files),
    };
  }

  /**
   * A send's turn document (today's `deliver`, `writeTurn`): the next number after the higher of the session counter and the
   * documents on disk, written durably with its author beside it, then counted so a later revive numbers after it.
   * A counter that cannot be saved refuses the write (the send then types nothing), as a revive's does.
   */
  private async writeSendTurn(
    id: SessionId,
    document: string,
    by: FerretTurnAuthor | undefined,
  ): Promise<FerretTurnWritten> {
    await this.ensureDocument(id).catch(() => false);
    const store = this.turnStore(id);
    const turn = await this.nextTurn(id, store, document, by);
    const file = await store.writeTurn(id, turn, document, by);
    await this.count(id, turn);
    return { turn, file };
  }

  /**
   * Gives every ferret the registry holds a session document, once, before any stamp or carry reads the fleet's lineage
   * (ruling #31b). A ferret started or resumed before the writer existed holds only `history.jsonl`, which the session
   * store indexes; today's strict ancestry refuses every stamp while an indexed session has no document, so without this
   * pass the first documented start would be refused fleet-wide. A ferret whose document cannot be made is named in the
   * log (its id only) and left as it was: its ancestry still refuses, as today's does.
   *
   * The gate is set the moment this is CALLED, before the ferret list is known, so the daemon half calls it while it
   * builds: a stamp can never run between the build and the pass and see the gate still open.
   */
  backfill(ferrets: () => Promise<readonly string[]>): Promise<void> {
    this.documented = (async () => {
      for (const ferret of await ferrets()) {
        // Parsed INSIDE the per-ferret catch: one id the session store refuses (upper case is a valid ferret id but
        // not a stored session id) is named and skipped, never the end of the pass for every ferret after it.
        const id = tryParseSessionId(ferret);
        if (id === undefined) {
          this.deps.log.warn('a ferret id is not a session id, so it was given no session document', { ferret });
          continue;
        }
        await this.ensureDocument(id).catch(() =>
          this.deps.log.warn('a ferret session document could not be made', { ferret: id }),
        );
      }
    })();
    return this.documented;
  }

  /**
   * THE SESSION-DOCUMENT WRITER (ruling #31b): makes the ferret's `config.json` (and the `state.json` beside it) from
   * the registry's record when it has none, and never touches one that is there. `false` when the registry holds no
   * record to make it from. A document that cannot be read throws (no catch): "unreadable" is never taken for "absent",
   * so a damaged document is never written over.
   */
  private async ensureDocument(id: SessionId): Promise<boolean> {
    if ((await this.deps.storage.readConfig(id)) !== undefined) return true;
    const seed = this.deps.seed?.(id);
    if (seed === undefined) return false;
    const full: SessionDocumentSeed = { ...seed, turn: await this.turnStore(id).latest(id) };
    const document = SessionConfigSchema.parse(sessionDocument(full, this.deps.clock.now()));
    const write = async () => {
      // Upserts: another writer that made it first wins, exactly as it wrote it.
      await this.deps.storage.upsertConfig(id, current => current ?? document);
      await this.deps.storage.upsertState(id, current => current ?? sessionStateDocument(full));
    };
    // A child's first write retains its lead first, as the lifecycle's create does.
    const parent = seed.record.parent;
    if (parent === undefined) await write();
    else await this.deps.storage.publishChild(parseSessionId(parent), write);
    return true;
  }

  /** The ferret's turn documents and completion markers, on its own folder. */
  turnStore(id: SessionId): FileResumeTurnStore {
    return new FileResumeTurnStore(this.root(id), id);
  }

  /**
   * The status the ferret was in when it last ended: the `from` of the latest `session.exited` event at the end of its journal FILE
   * (the settle of its end writes it; `appendHistory` does not touch the session index, so the file is read, not the index).
   * `undefined` whenever that exit may be an OLDER death's: a `session.resumed`, `session.restarted` or `session.stopped` line stands after it (the
   * ferret was brought back or stopped since, and the exit of THIS end was never written: the record is made durable before the
   * event and a failed write is only logged). `undefined` too when it has no journal, no such event, or the read fails: whoever
   * asks then keeps what it did before.
   */
  private async exitedFrom(id: SessionId): Promise<string | undefined> {
    try {
      const records = await this.deps.storage.tailRecords(id);
      const at = records.findLastIndex(record => record.type === 'session.exited');
      if (at < 0) return undefined;
      // A line that brings the ferret back or stops it AFTER the exit means the exit is an older death's.
      if (records.slice(at + 1).some(record => AFTER_AN_EXIT.has(record.type))) return undefined;
      const from = (records[at]?.data as { readonly from?: unknown } | undefined)?.from;
      return typeof from === 'string' ? from : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether a declared wait (`fy signal waiting`) was still OPEN when the ferret last ended, read from the journal FILE: the
   * registry and `waiting.json` are no witness, because settling a ferret that was found dead takes its wait away (a stopped ferret
   * holds none) BEFORE anyone asks. A `session.waiting` line opens it; a `session.waiting_cleared`, or any line that brought the
   * ferret back or stopped it, closes it; what stands open at the last `session.exited` is the answer. `undefined` when there is no
   * such exit, or a line after it shows the exit is an older death's. A read that fails THROWS, and so does a journal that holds no
   * deciding line within the larger read: whoever asks keeps today's text.
   */
  private async waitingAtEnd(id: SessionId): Promise<boolean | undefined> {
    // Back from the last exit to the first line that DECIDES (a wait opens it; a clearing, a return or a stop closes it). The answer
    // is proved by such a line, or by the read reaching the journal's beginning: a window that holds neither is read once more, larger
    // and only then; one that still holds neither throws, so whoever asks keeps today's text (never a silent return on a guess).
    for (const maxBytes of WAIT_READS) {
      const { records, fromStart } = await this.deps.storage.tailRecordsReaching(id, maxBytes);
      const at = records.findLastIndex(record => record.type === 'session.exited');
      if (at < 0) return undefined;
      if (records.slice(at + 1).some(record => AFTER_AN_EXIT.has(record.type))) return undefined;
      for (let index = at - 1; index >= 0; index -= 1) {
        const type = records[index]?.type;
        if (type === 'session.waiting') return true;
        // The clock ended it (the monitor's expiry): its wake may never have reached the ferret, so the wait is still owed. Anybody
        // else's clearing, a return and a stop close it; a line from before the mark existed counts as closed, as it always did.
        if (type === 'session.waiting_cleared') return clearedByClock(records[index]?.data);
        if (type !== undefined && AFTER_AN_EXIT.has(type)) return false;
      }
      if (fromStart) return false;
    }
    throw new Error('the journal holds no line that decides whether a wait was open');
  }

  /**
   * The time of the latest `session.resumed` line at the end of the journal FILE (`undefined` when there is none, it has no time,
   * or the read fails). It is the instant the ferret was brought back with its conversation: written after the launch succeeded.
   */
  private async resumedAt(id: SessionId): Promise<string | undefined> {
    try {
      const records = await this.deps.storage.tailRecords(id);
      return records.findLast(record => record.type === 'session.resumed')?.time;
    } catch {
      return undefined;
    }
  }

  /**
   * A revive's turn (today's `SessionResumeService.relaunch`, the turn half): the markers the previous turn left are
   * cleared, and unless the revive invents no turn (an interactive ferret resumed with no message, today's `bare`) the
   * numbered document is written durably first, then counted, all before the relaunch (today's order). Each attempt
   * takes a fresh number ({@link nextTurn}), so a document is never rewritten with other words or left with another
   * turn's author; only an exact replay of a turn written but never counted hands the same document over again.
   */
  private async revive(id: SessionId, request: ReviveTurnRequest): Promise<ReviveTurn | undefined> {
    // A document that cannot be made or read does not stop the revive: the number then comes from the files on disk.
    await this.ensureDocument(id).catch(() => false);
    const store = this.turnStore(id);
    const trimmed = request.message?.trim();
    // No turn is invented when there is nothing to type: an interactive ferret resumed with no message (today's `bare`), and any
    // ferret resumed with the explicit `SAY_NOTHING` (a finished turn that comes back silently). An auto ferret resumed with NO
    // message at all still gets the default prompt.
    const bare = !trimmed && (request.mode === 'interactive' || request.message !== undefined);
    let turn: ReviveTurn | undefined;
    if (!bare) {
      const settings = defaultSessionResumeSettings;
      const document = resumeTurnDocument(trimmed ?? settings.defaultResumePrompt, settings);
      const number = await this.nextTurn(id, store, document, request.by);
      const file = await store.writeTurn(id, number, document, request.by);
      turn = { turn: number, file, instruction: resumeTurnInstruction(file, document) };
    }
    await store.clearMarkers(id);
    // Today's order: the counter is saved BEFORE the relaunch (today's `session.resuming` transition carries the
    // turn), so every attempt that wrote a turn holds its own number, and a relaunch that then fails leaves its
    // document on disk as the evidence of what the agent was about to be handed. A counter that cannot be saved
    // refuses the relaunch, as today's transition did; the document stays, and only an exact replay reuses it.
    if (turn !== undefined) await this.count(id, turn.turn);
    return turn;
  }

  /**
   * The number a revive's turn takes: the one after the HIGHER of the counter the session document holds and the
   * documents on disk, so a turn is never numbered onto a document that is already there, whoever wrote it. The one
   * exception is an exact replay — the highest document is above the counter (written, never counted) and its words
   * and author record are exactly the new ones — which hands that same document over again, proved in place.
   */
  private async nextTurn(
    id: SessionId,
    store: FileResumeTurnStore,
    document: string,
    by: ReviveTurnRequest['by'],
  ): Promise<number> {
    const counted = (await new StorageResumeRepository(this.deps.storage).read(id).catch(() => undefined))?.turn ?? 0;
    const latest = await store.latest(id);
    if (latest > counted && (await store.matches(id, latest, document, by))) return latest;
    return Math.max(counted, latest) + 1;
  }

  /** The session document counts `turn`, so the next revive numbers after it. */
  private async count(id: SessionId, turn: number): Promise<void> {
    try {
      await this.deps.storage.updateState(id, current => ({
        ...(typeof current === 'object' && current !== null && !Array.isArray(current) ? current : {}),
        turn,
      }));
    } catch (error) {
      this.deps.log.warn('a revive turn could not be counted, so the ferret was not relaunched', { ferret: id });
      throw error;
    }
  }

  /** The most bytes of `question-asked.json` read: a hook payload is a few kilobytes, so a larger file is not one. */
  private static readonly ASKED_QUESTION_LIMIT = 262_144;

  /**
   * THIS ferret's `question-asked.json` as the hook left it, bounded, and WHEN THE HOOK WROTE IT: the file's own
   * modification time, read from the fenced root (the hook replaces the file whole for every question, so a changed
   * payload is a new question and the time moves with it). That is the authoritative asking time: a daemon that meets the
   * file late (a restart, a question answered before the first look) still dates it when it was asked, so a transcript
   * that has since moved on retires it. First-read time is never substituted: it is always later than the answer. A file
   * whose time cannot be read is `undefined`, like an absent one, so it is never shown on a guess. `undefined` too when
   * the file is absent, unreadable or over the bound; reading never throws.
   */
  private async readAskedQuestion(
    id: SessionId,
  ): Promise<{ readonly payload: string; readonly writtenAt: Instant } | undefined> {
    try {
      const root = this.root(id);
      const named = root.resolve(QUESTION_ASKED_FILE);
      if (!named.ok) return undefined;
      const bytes = await root.readBytes(named.value, SessionFiles.ASKED_QUESTION_LIMIT + 1);
      if (bytes.length > SessionFiles.ASKED_QUESTION_LIMIT) return undefined;
      const payload = new TextDecoder().decode(bytes);
      const stat = await root.stat(named.value);
      if (stat === undefined || stat.kind !== 'file' || !Number.isFinite(Date.parse(stat.modified))) return undefined;
      return { payload, writtenAt: stat.modified };
    } catch {
      return undefined;
    }
  }

  /**
   * A message too long to type into a busy pane, written to the ferret's own `channel/queued-<send id>.md` (today's
   * `FileSendTurnStore.writeQueuedPayload`): the folder made `0700` first, the file published durably and `0600`
   * through a temporary name, so an agent that opens the path the instant it is told never reads half a message. The
   * same send id rewrites the same file; an absent or out-of-grammar one takes a fresh id. Answers the absolute path.
   */
  private async writeQueued(id: SessionId, payload: string, sendId: string | undefined): Promise<string> {
    const root = this.root(id);
    await new OwnFolder(root).ensure();
    const relative = (sendId === undefined ? undefined : queuedPayloadFile(sendId)) ?? queuedPayloadFile(randomUUID());
    const named = relative === undefined ? undefined : root.resolve(relative);
    if (named === undefined || !named.ok) throw new Error('a queued message file of this ferret could not be named');
    await root.publish(named.value, new TextEncoder().encode(`${payload}\n`), { mode: 0o600 });
    return named.value;
  }

  /** The most bytes of a queued message read back: it is the person's words, so a larger file is not one this reads. */
  private static readonly QUEUED_READ_LIMIT = 4_194_304;

  /** `channel/queued-<send id>.md` as {@link writeQueued} filed it (its closing newline off); `undefined` when absent, unnamed or unreadable. */
  private async readQueued(id: SessionId, sendId: string): Promise<string | undefined> {
    try {
      const relative = queuedPayloadFile(sendId);
      const root = this.deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: `${id}/channel` });
      const named = relative === undefined ? undefined : root.resolve(relative.slice('channel/'.length));
      if (named === undefined || !named.ok) return undefined;
      const bytes = await root.readBytes(named.value, SessionFiles.QUEUED_READ_LIMIT + 1);
      return bytes.length > SessionFiles.QUEUED_READ_LIMIT
        ? undefined
        : new TextDecoder().decode(bytes).replace(/\n$/u, '');
    } catch {
      return undefined;
    }
  }

  /**
   * The files a start was given (`start -f`) or a send carries, written into the ferret's own `attachments/` folder
   * THROUGH A HANDLE SCOPED TO THAT FOLDER ALONE (`attachmentsRoot`): the kernel proves, at every filesystem call, that no
   * link lies from the home down to it, so an `attachments` that is a link (to a sibling in the session or anywhere
   * outside) refuses with nothing written, and a missing one is made a real `0700` directory. Each file is published
   * durably and `0600` through a temporary name (a `folder` below it is made `0700` by the publish). A name or folder
   * that is not a bare name writes nothing at all, before the first file is written.
   */
  private async writeAttachments(id: SessionId, files: readonly OpeningFile[]): Promise<void> {
    const root = this.attachmentsRoot(id);
    const bare = (name: string): boolean => /^[^/\\\0]+$/u.test(name) && name !== '.' && name !== '..';
    const named = files.map(file => {
      const relative =
        bare(file.name) && (file.folder === undefined || bare(file.folder))
          ? [...(file.folder === undefined ? [] : [file.folder]), file.name].join('/')
          : undefined;
      const path = relative === undefined ? undefined : root.resolve(relative);
      if (path === undefined || !path.ok) throw new Error('an attachment of this ferret could not be named');
      return { path: path.value, contents: file.contents };
    });
    await new OwnFolder(this.root(id)).ensure();
    await new OwnFolder(root).ensure();
    await this.requirePrivateAnchor(root);
    for (const { path, contents } of named)
      await root.publish(path, typeof contents === 'string' ? new TextEncoder().encode(contents) : contents, {
        mode: 0o600,
      });
  }

  /**
   * Files a plugin made, written into the ferret's own `media/` folder THROUGH A HANDLE SCOPED TO THAT FOLDER ALONE
   * (`mediaRoot`), the same way {@link writeAttachments} writes `attachments/`: the folder is made a real `0700`
   * directory, a link anywhere above it or a folder that is not private refuses before the first file, and each file is
   * published durably and `0600` through a temporary name. Media is flat: a name that is not bare writes nothing.
   */
  private async writeMedia(id: SessionId, files: readonly OpeningFile[]): Promise<void> {
    const root = this.mediaRoot(id);
    const named = files.map(file => {
      const bare = /^[^/\\\0]+$/u.test(file.name) && file.name !== '.' && file.name !== '..';
      const path = bare && file.folder === undefined ? root.resolve(file.name) : undefined;
      if (path === undefined || !path.ok) throw new Error('a media file of this ferret could not be named');
      return { path: path.value, contents: file.contents };
    });
    await new OwnFolder(this.root(id)).ensure();
    await new OwnFolder(root).ensure();
    await this.requirePrivateAnchor(root);
    for (const { path, contents } of named)
      await root.publish(path, typeof contents === 'string' ? new TextEncoder().encode(contents) : contents, {
        mode: 0o600,
      });
  }

  /**
   * Refuses, before the first file is written, an `attachments` anchor that is not private to the daemon: any folder from
   * the home down to it that is a link, is owned by someone else (or by an owner that cannot be determined) or is writable
   * by its group or everyone. The judgement is the kernel's one primitive (`RootHandle.checkPrivateChain`), not a copy;
   * a caller words the refusal for its person (a send says "they could not be written").
   */
  private async requirePrivateAnchor(root: RootHandle): Promise<void> {
    const anchor = root.resolve('.');
    if (!anchor.ok) throw new Error(`the attachments folder of this ferret could not be named (${anchor.error})`);
    const verdict = await root.checkPrivateChain(anchor.value);
    if (!verdict.ok) throw new Error(`the attachments folder of this ferret is not private: ${verdict.error.reason}`);
  }

  /**
   * The ferret's `attachments/` folder and NOTHING else of its session: a `sessions` handle scoped to
   * `<ferret>/attachments`, so the kernel's no-link, checked-descriptor walk covers the folder itself and a fence breach
   * is refused at the operation, not by a name check on a whole-session handle.
   */
  private attachmentsRoot(ferret: string): RootHandle {
    return this.deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: `${ferret}/${ATTACHMENTS_FOLDER}` });
  }

  /** The ferret's `media/` folder and nothing else of its session (F-0327): what `scope=media` reads. */
  mediaRoot(ferret: string): RootHandle {
    return this.deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: `${ferret}/${MEDIA_FOLDER}` });
  }

  /** The ferret's own `sessions` handle: one minted folder, internal, private. */
  root(ferret: string): RootHandle {
    return this.deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: ferret });
  }

  environmentStore(id: SessionId): FileSessionEnvironmentStore {
    return new FileSessionEnvironmentStore(this.root(id), id);
  }

  /**
   * Deletes an ended ferret's `environment.json` (its credential is dead once it has ended), on the ferret's own queue
   * and only while `stillEnded` still says it has: a resume that began first has a new credential to keep. Never
   * follows a link, a missing file is fine, and the ferret's folder is not made for it. Throws a real fault for the
   * caller to log.
   */
  async removeEnvironment(id: SessionId, stillEnded: () => boolean): Promise<void> {
    await this.serial.run(id, async () => {
      if (stillEnded()) await this.environmentStore(id).remove(id);
    });
  }

  taskStore(id: SessionId): FileSessionTaskStore {
    return new FileSessionTaskStore(this.root(id), id);
  }

  effectLedger(id: SessionId): FileSessionEffectLedger {
    return new FileSessionEffectLedger(this.root(id), id);
  }

  /** Makes the ferret's folder (`0700`) or narrows an existing wider one: before anything is written for this launch. */
  private async prepare(ferret: string): Promise<void> {
    await new OwnFolder(this.root(parseSessionId(ferret))).ensure();
  }

  /**
   * A START records who caused the ferret, in its session document, which the session-document writer makes first from
   * the registry's record (ruling #31b), after the boot's backfill has given every held ferret one. The ancestry is then
   * read STRICTLY, as today's start reads it, so a damaged, unreadable or vanished ancestor refuses the start. Only a
   * ferret the registry does not hold (none in this build reaches here) has no document to make; it records nothing and
   * says so. A document that is there and cannot take the stamp refuses the start.
   */
  private async stampAtStart(request: SessionSpawnRequest): Promise<string | undefined> {
    const id = parseSessionId(request.id);
    await this.documented.catch(() => undefined);
    if (!(await this.ensureDocument(id))) {
      this.deps.log.warn('a ferret has no session document yet, so its spawn stamp was not recorded', { ferret: id });
      return undefined;
    }
    const stamped = this.stamper.stamp(request, await this.ancestry.snapshot());
    // The port admitted this start as outside the Warden's tree, reading the ancestry on its own: if lineage resolves
    // true here after all (a resume of the parent strengthened its stamp in between), the start is refused rather than
    // recorded as the Warden's descendant. The sentence names nothing the caller supplied.
    if (request.notInWardenTree === true && stamped.provenance.wardenLineage)
      throw new Error('a start the port admitted as outside the Warden’s tree would be stamped into it');
    const stored = await this.provenance.read(id);
    // The stored stamp wins: a start over a document that already carries one (a retried start) never rewrites it.
    if (stored.provenance !== undefined) return stored.provenance.wardenLineage ? stored.label : undefined;
    await this.provenance.write(id, {
      provenance: stamped.provenance,
      ...(stamped.label === undefined ? {} : { label: stamped.label }),
    });
    // What the stamp FORCED (the Warden's label below the Warden) is told to the launch, which carries it to the record.
    return stamped.provenance.wardenLineage ? stamped.label : undefined;
  }

  /**
   * A RESUME brings the stamp forward: the recorder re-resolves lineage and only ever strengthens it, the stored
   * document winning on every spawn fact. A copy of today's `recordRelaunchProvenance`: the label and parent are the
   * ones the session's OWN document holds, never the registry's, because a move, a handover or an owner's edit may
   * have changed either there since the record was written, and a registry label written over the document's would
   * both drop the owner's edit and restamp a warden's child as nobody's.
   *
   * The document is read STRICTLY, as today's `sessions.get` reads it: one that cannot be read, or fails
   * `SessionConfigSchema`, throws, so the resume writes nothing and the stamp on disk stays as it was. The error names
   * the id only. A ferret that ran before the writer existed is given its document first (ruling #31b).
   */
  private async carryOnResume(ferret: string): Promise<string | undefined> {
    const id = parseSessionId(ferret);
    await this.documented.catch(() => undefined);
    // A ferret that ran before the writer existed gets its document now; no catch: an unreadable one brings nothing.
    await this.ensureDocument(id);
    const document = await this.deps.storage.readConfig(id);
    if (document === undefined) return undefined;
    const parsed = SessionConfigSchema.safeParse(document);
    if (!parsed.success)
      throw new Error(`session ${id}'s configuration is damaged, so its spawn stamp was not brought forward`);
    const { label, parent } = parsed.data;
    const recorded = await this.recorder.recordRelaunch({
      id,
      ...(label === undefined ? {} : { label }),
      ...(parent === undefined ? {} : { parent }),
      // A resume is not a spawn: `restamp` recovers the origin from the stored stamp when there is one, and a session
      // with no stamp and no parent was a root start, which is the human case (today's rule, word for word).
      requestedByHuman: parent === undefined,
    });
    return recorded.provenance.wardenLineage ? recorded.label : undefined;
  }
}
