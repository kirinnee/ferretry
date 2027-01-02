import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { KitOnePair } from '../../contract/index.ts';
import { FleetManifestSchema, type HarnessKind } from '../lib/manifest.ts';
import {
  keptAsideName,
  keptAsideText,
  MAX_KEPT_DAMAGE_BYTES,
  manifestRebuiltSentence,
  readManifestText,
} from '../lib/manifest-reading.ts';
import {
  ABSENT_DOCUMENT_REVISION,
  type FleetApplyCommittedState,
  type FleetApplyFailure,
  FleetApplyFailureError,
  type FleetApplyPlan,
  type FleetApplyPreview,
  type FleetApplyResult,
  type FleetDocumentWrite,
  type FleetProvisioner,
  type HomeStanding,
  type FleetWriteOperation,
  type MaterialisedRecord,
  type SettingsLayerSource,
  type SkippedDestination,
  type UnlessUnrecorded,
} from '../lib/provisioning.ts';
import {
  mergeSettingsLayers,
  parseSettings,
  type SettingsFormat,
  type SettingsObject,
  serializeSettings,
  stableJson,
} from '../lib/settings.ts';
import { type HomeLines, type HomePair, homeBesideLogin, waitingMarkOf } from '../lib/account/one-pair.ts';
import { LIST_LINE, listMembers, listsRecorded, withOwnEntries } from '../lib/account/own-entries.ts';
import type { OpenWindows } from '../lib/service/windows.ts';
import { AlreadyExistsError, type FleetDisk } from './fleet-disk.ts';
import { FileMutationJournal, isMutationReservedName, STAGE_PREFIX } from './mutation-journal.ts';
import type { ApplyLock, MutationJournal, SharedHistoryPooling } from './ports.ts';

/*
 * The provisioner is written over `FleetDisk` (`./fleet-disk.ts`): every file call is an asynchronous call on the
 * kernel's `fleet` root. The order of operations, the checks and every sentence are today's, with these declared
 * differences, each a consequence of what a root offers:
 *
 *  - Copies are staged and published by `rename` onto free names. A new tree appears whole; a recorded shared tree is
 *    refreshed per child so the owner's entries stay. Undo evidence is sealed before publication.
 *  - A link inside a copied folder is SKIPPED by the root, not dereferenced, and a file with a second hard link is
 *    skipped too. A sign-in file anywhere in a copied folder refuses the copy (S144).
 *  - A link leads to the target's REAL path, not to the spelling the plan used.
 *  - Modes are the root's: an internal root keeps owner bits only (`mode & 0o700`) when a mode is SET on an existing
 *    entry (a copied folder or file); a file created by `create` keeps exactly the mode it was given.
 *  - A source outside the fleet's assets and the harness homes is refused in a sentence: it has no root a plugin may
 *    declare (S43). Both are read through roots scoped to them, so a link that leaves the folder at ANY hop is refused,
 *    and a sign-in is refused by its real path too (S144); the stored credentials are only a dangling link's target.
 *  - The shared-history migration is `conversation`'s (GAP(conversation)).
 */

/** One account home a shared-history preview could not read. GAP(conversation): the preview shape is the pool's. */
interface HistoryRefusal {
  readonly account: string;
  readonly home: string;
  readonly reason: string;
}

/** A folder an apply makes on the way to a file, as `mkdir` makes one by default (the umask applies). */
const DEFAULT_FOLDER_MODE = 0o777;
const PRIVATE_FILE_MODE = 0o600;

/** The largest file the provisioner reads whole to judge it (a wrapper, a settings file, a record, a document). */
const MAX_READ_BYTES = 4 * 1024 * 1024;

/** How many entries one folder may hold before it is too big to vouch for (see `stampTree`). A bound on work. */
const MAX_STAMPED_ENTRIES = 20_000;

const MaterialisedRecordSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(z.string()).readonly(),
  hashes: z.record(z.string(), z.string()).readonly().optional(),
  links: z.record(z.string(), z.string()).readonly().optional(),
  dirs: z.array(z.string()).readonly().optional(),
  trees: z.record(z.string(), z.string()).readonly().optional(),
  members: z.record(z.string(), z.string()).readonly().optional(),
});

/** Parsed JSON, or `undefined` for text that is not JSON. */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A record as the provisioner reads it. No record, or one that is not one, holds nothing: nothing is then provably the plan's. */
interface RecordView {
  readonly entries: ReadonlySet<string>;
  readonly hashes: Readonly<Record<string, string>>;
  readonly links: Readonly<Record<string, string>>;
  readonly dirs: ReadonlySet<string>;
  /** Each folder's `stampTree` proof as Ferretry left it; a folder name alone proves nothing. */
  readonly trees: Readonly<Record<string, string>>;
  readonly members: Readonly<Record<string, string>>;
  /** A record from before links were fingerprinted: it has no `links`, so it cannot vouch for one. */
  readonly withoutLinks: boolean;
  /** A record from before members were recorded: it has no `members`, so every member there reads as the person's. */
  readonly withoutMembers: boolean;
}

/** No record at all is not a record from before: there is nothing to claim by. */
const NO_RECORD: RecordView = {
  entries: new Set(),
  hashes: {},
  links: {},
  dirs: new Set(),
  trees: {},
  members: {},
  withoutLinks: false,
  withoutMembers: false,
};

/** What is at a name NOW, in the terms a record can vouch for. */
type Observed =
  | { readonly kind: 'file'; readonly hash: string }
  | { readonly kind: 'link'; readonly stamp: string }
  | { readonly kind: 'dir'; readonly stamp: string | undefined }
  | { readonly kind: 'other' };

/** Why the entry captured at a name may, or may not, be taken away. */
type Verdict = 'ours' | 'edited' | 'unrecorded';

/**
 * Whether what is there NOW is what `record` says Ferretry wrote at `key`. A file: the same hash. A link: the same stamp.
 * A folder requires a complete stamp; a name or an incomplete record never proves ownership.
 */
function verdictOf(record: RecordView, key: string, seen: Observed): Verdict {
  if (seen.kind === 'file') {
    const hash = record.hashes[key];
    if (hash === undefined) return 'unrecorded';
    return hash === seen.hash ? 'ours' : 'edited';
  }
  if (seen.kind === 'link') {
    const stamp = record.links[key];
    if (stamp === undefined) return 'unrecorded';
    return stamp === seen.stamp ? 'ours' : 'edited';
  }
  if (seen.kind === 'dir') {
    // A recorded folder is Ferretry's only while what is INSIDE it is what Ferretry left; the name alone vouches for nothing.
    if (record.dirs.has(key)) {
      const stamp = record.trees[key];
      return stamp !== undefined && stamp === seen.stamp ? 'ours' : 'edited';
    }
    return 'unrecorded';
  }
  return 'unrecorded';
}

/** How the record names a line of the settings file beside the `<key>.<member>` ones. */
const HOME_LINE = 'settings:';

const isPlainRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Everything one apply learns while it runs, keyed by the record of the runtime home it is about. */
interface ApplyState {
  /** Evidence of OUR writes, captured from private copies or planned bytes, never from a published directory listing. */
  readonly written: Map<string, Observed>;
  readonly skipped: SkippedDestination[];
  /** The lines of a home that name a place or bring a key and are not the profile's, by settings file. */
  readonly homeLines: Map<string, HomeLines>;
  /** Entries this apply left as found, per record: a record is ONE runtime's, so a name is never shared between two. */
  readonly declined: Map<string, Set<string>>;
  /** The `replaceKeys` members this apply wrote, per record, as `<key>.<member>` to the hash of the value. */
  readonly members: Map<string, Record<string, string>>;
  /** Each record as it was before this apply, read once. */
  readonly records: Map<string, RecordView>;
}

/** A name that is exactly one entry of its directory: never a path that could reach outside it. */
const isSingleComponent = (name: string): boolean =>
  name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes(path.sep);

/**
 * Drop a staged replacement without ever becoming the reported failure. These run in a `finally`, on both the
 * succeeding and the failing path: a throw here would replace the error that caused the failure. Leftovers carry a
 * reserved prefix, are skipped by the sweep, and are inert.
 */
async function discardQuietly(disk: FleetDisk, staged: string): Promise<void> {
  try {
    if ((await disk.lstat(staged)) !== undefined) await disk.remove(staged);
  } catch {
    // Deliberately swallowed: see above.
  }
}

/**
 * Whether this operation enters its destination as a directory rather than replacing it. One predicate for the two
 * places that ask, because they must agree: the preflight and the mutation boundary check the same question.
 */
const traversesDestination = (operation: FleetWriteOperation): boolean =>
  operation.kind === 'directory' || operation.kind === 'prune' || operation.kind === 'prune-directory';

/**
 * Put the lock residue inside the committed state as well as on the error that carries it: a committed apply whose
 * history migration then failed reports what the host now IS, and a claim nobody could clear blocks the next apply.
 */
function withLockResidue(failure: FleetApplyFailure, lockResidue: string): FleetApplyFailure {
  if (failure.kind !== 'history-failed-after-commit') return failure;
  return { ...failure, committed: { ...failure.committed, lockResidue } };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const sha256Text = (text: string): string => sha256(new TextEncoder().encode(text));
const hashOf = (value: unknown): string => sha256Text(stableJson(value));

/** The sentence for an entry left as found: its name and what happened, never what it holds. */
function leftReason(name: string, seen: Observed, verdict: Verdict, why: 'write' | 'remove'): string {
  if (seen.kind === 'file' && verdict === 'edited') {
    return why === 'write'
      ? `${name} was edited in the runtime home; Ferretry left it. Delete it to let Ferretry write it again.`
      : `${name} was edited in the runtime home since Ferretry wrote it; Ferretry left it`;
  }
  if (seen.kind === 'file' && verdict === 'unrecorded' && why === 'write') {
    return `${name} predates Ferretry's tracking; Ferretry left it. Delete it to get the generated one.`;
  }
  if (seen.kind === 'dir' && verdict === 'edited') {
    return `${name} has something in it that Ferretry did not put there (or changed); Ferretry left the whole folder`;
  }
  if (seen.kind === 'link' && verdict === 'edited') return `${name} is not the link Ferretry made; Ferretry left it`;
  return `${name} was not put there by Ferretry; Ferretry left it`;
}

/**
 * Writes a plan to the fleet folder.
 *
 * Every path is checked against the fleet folder, so a configuration cannot talk this adapter into writing anywhere
 * else. A file is created exclusively (the root links a private temporary into place), so a reader never observes a
 * half-written wrapper or manifest. The manifest is published after ordinary operations and before history migration:
 * it records the provisioned fleet even when a separate history migration subsequently fails.
 */
export class FileFleetProvisioner implements FleetProvisioner {
  /** Tail of the serialized apply chain. Reads and previews are unaffected. */
  private queue: Promise<void> = Promise.resolve();
  constructor(
    /** The fleet root and the folders a component may come from (`./fleet-disk.ts`). */
    private readonly disk: FleetDisk,
    /** The claim for the fleet whose manifest is at the path (`./apply-claim.ts`). */
    private readonly claimFor: (manifestPath: string) => ApplyLock,
    private readonly sharedHistory?: SharedHistoryPooling,
    /**
     * Run around the mutation itself, once the claim is held and before anything is moved aside.
     *
     * A published name is ABSENT between being moved aside and its replacement being created, so a reader in that gap
     * sees no manifest, no ids and no wrapper — not the old fleet and not the new one (S67). A daemon passes the section
     * that keeps its own readers out of that gap. It wraps only the mutation, never the wait for the claim, and ends at
     * the commit or at the rollback of a failure. Absent, the mutation simply runs.
     */
    private readonly publishing?: <T>(mutate: () => Promise<T>) => Promise<T>,
    /** Told, in one plain line, that an unreadable manifest is being rebuilt (the file is named, its contents never). */
    private readonly say?: (sentence: string) => void,
    /** The time an aside file records as `keptAt`. */
    private readonly now: () => Date = () => new Date(),
    /** What a harness says of the lines that name a place or bring a key, asked at the write. */
    private readonly onePair: (harness: HarnessKind) => KitOnePair | undefined = () => undefined,
    /** Whether a window runs in this home now, or nobody can tell. */
    private readonly windows: Pick<OpenWindows, 'look'> = { look: async () => ({ now: 'none' }) },
  ) {}

  async preview(plan: FleetApplyPlan): Promise<FleetApplyPreview> {
    await this.preflightPlan(plan);
    const sharedHistory = await this.previewSharedHistory(plan);
    return {
      ...plan,
      operations: await this.previewOperations(plan.operations, sharedHistory),
      sharedHistory,
    };
  }

  /**
   * Materialize a plan, all of it or none of it.
   *
   * `documents` are files of the fleet folder (the asset tree) and are written first, inside the same boundary, because
   * a document and the fleet it describes are only atomic together. A document outside the fleet folder (a
   * configuration file) is refused here: it is written by the all-or-none config writer BEFORE this runs.
   *
   * The commit point is the manifest. Everything before it is undone on failure; the history migration that follows has
   * its own boundary and never rolls the fleet back, so a failure there is reported as the different thing it is.
   */
  async apply(plan: FleetApplyPlan, documents: readonly FleetDocumentWrite[] = []): Promise<FleetApplyResult> {
    // One apply at a time per state home. Two overlapping applies capture each other's writes as "the state before",
    // so their rollbacks undo one another. The queue orders callers inside this one object; the claim orders this
    // object against anything else that applies.
    // Containment is decided before the claim: the claim lives beside the manifest, so taking it first would create a
    // folder for a plan that is about to be refused.
    await this.assertWritablePath(plan.manifestPath);
    const lock = this.claimFor(plan.manifestPath);
    await this.assertWritablePath(lock.path);
    const guarded = async (): Promise<FleetApplyResult> => {
      const token = await lock.acquire();
      try {
        const result = await this.applyExclusively(plan, documents);
        const lockResidue = await lock.release(token);
        return lockResidue === undefined ? result : { ...result, lockResidue };
      } catch (error) {
        // The release runs either way, and its residue never changes what the apply was.
        const lockResidue = await lock.release(token);
        if (lockResidue === undefined) throw error;
        if (error instanceof FleetApplyFailureError) {
          throw new FleetApplyFailureError(withLockResidue(error.failure, lockResidue), lockResidue);
        }
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}; the exclusive apply claim at ${lockResidue} could not be cleared`,
          { cause: error },
        );
      }
    };
    const run = this.queue.then(guarded, guarded);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  private async applyExclusively(
    plan: FleetApplyPlan,
    documents: readonly FleetDocumentWrite[],
  ): Promise<FleetApplyResult> {
    await this.preflightApply(plan, documents);

    const journal: MutationJournal = new FileMutationJournal(this.disk, target => this.assertWritablePath(target));
    const prunedWrappers: string[] = [];
    const state: ApplyState = {
      skipped: [],
      homeLines: new Map(),
      declined: new Map(),
      members: new Map(),
      records: new Map(),
      written: new Map(),
    };
    const skipped = state.skipped;
    let operationCount = 0;
    let stage = 'the configuration and asset documents';

    // Everything a reader could catch moved aside — the documents, the operations, the manifest and a rollback of any
    // of them — and nothing after the commit, which leaves every published name in place.
    const mutate = async (): Promise<void> => {
      await this.keepUnreadableManifest(plan.manifestPath);
      try {
        for (const document of documents) {
          const mark = journal.beginOperation();
          await this.writeDocument(document, journal);
          await journal.sealOperation(mark);
        }

        for (const operation of plan.operations) {
          stage = `${operation.kind} ${operation.path}`;
          // Recheck at the mutation boundary as well: an earlier operation must not be able to replace an ancestor
          // with a link after the all-or-nothing preflight approved this destination.
          await this.assertOperationWritable(operation);
          const mark = journal.beginOperation();
          const pruned = await this.applyOperation(operation, journal, state);
          await journal.sealOperation(mark);
          operationCount += 1;
          prunedWrappers.push(...pruned);
        }

        stage = `the fleet manifest ${plan.manifestPath}`;
        const mark = journal.beginOperation();
        await this.writeManifest(plan, journal);
        await journal.sealOperation(mark);
      } catch (error) {
        throw await this.rollback(journal, stage, error);
      }
    };
    await (this.publishing === undefined ? mutate() : this.publishing(mutate));

    // Committed. Cleanup from here is best-effort and never reclassifies a successful apply.
    const backupResidue = await journal.discard();
    // A function, because a shared-history migration this host cannot make safely is skipped below and joins it.
    const residue = () => ({
      ...(backupResidue.length === 0 ? {} : { backupResidue }),
      ...(skipped.length === 0 ? {} : { skipped: [...skipped] }),
      ...(state.homeLines.size === 0
        ? {}
        : { homeLines: [...state.homeLines].map(([file, lines]) => ({ path: file, ...lines })) }),
    });

    const committed = (sharedHistory: FleetApplyPreview['sharedHistory']): FleetApplyCommittedState => ({
      accountCount: plan.manifest.accounts.length,
      operationCount,
      manifestPath: plan.manifestPath,
      manifest: plan.manifest,
      prunedWrappers,
      sharedHistory,
      ...residue(),
    });

    const sharedHistory = [];
    for (const request of plan.sharedHistoryRequests ?? []) {
      try {
        sharedHistory.push(await this.sharedHistoryPooling().materialize(request));
      } catch (error) {
        // Not made: the rest of the apply stands. v4 had a pooling, so a person never read about one that is missing;
        // this is not told as a skipped file either (GAP(shared-history): the pooling is not built in 5.0 yet).
        if (this.sharedHistoryPooling().isUnavailable(error)) continue;
        throw new FleetApplyFailureError({
          kind: 'history-failed-after-commit',
          failedHarness: request.kind,
          reason: error instanceof Error ? error.message : String(error),
          committed: committed(sharedHistory),
        });
      }
    }

    return {
      accountCount: plan.manifest.accounts.length,
      operationCount,
      manifestPath: plan.manifestPath,
      prunedWrappers,
      sharedHistory,
      ...residue(),
    };
  }

  /** Undo the batch and classify what the host is now, which is the only thing a caller can act on. */
  private async rollback(journal: MutationJournal, stage: string, error: unknown): Promise<Error> {
    const { unrestored, displaced } = await journal.rollback();
    const reason = error instanceof Error ? error.message : String(error);
    // "Rolled back" is a claim about the host, not about the fleet: anything of somebody else's that had to be moved out
    // of the way leaves a renamed path and a reserved file behind, so it belongs with the incomplete outcomes.
    if (unrestored.length === 0 && displaced.length === 0) {
      return new FleetApplyFailureError({ kind: 'rolled-back', failedOperation: stage, reason });
    }
    return new FleetApplyFailureError({
      kind: 'rollback-incomplete',
      failedOperation: stage,
      reason,
      unrestored,
      ...(displaced.length === 0 ? {} : { displaced }),
    });
  }

  private async writeDocument(document: FleetDocumentWrite, journal: MutationJournal): Promise<void> {
    await this.assertWritablePath(document.path);
    await journal.captureDirectory(path.dirname(document.path));
    await journal.capture(document.path);
    // Checked here and nowhere earlier. The capture has already moved whatever was at the path out of everyone's
    // reach, so what it moved aside is exactly what this write is replacing and the answer cannot go stale between the
    // question and the write. Unconditional, deliberately: a write that expected to find a file and finds nothing is a
    // write whose author never saw the deletion, and recreating the file would silently undo it.
    if (document.expect !== undefined) await this.assertExpected(document, journal);
    // The capture has already moved the old document aside, so leaving the path empty IS the removal.
    if (document.remove === true) return;
    await this.writeFileAtomically(document.path, document.content, document.mode);
  }

  private async assertExpected(document: FleetDocumentWrite, journal: MutationJournal): Promise<void> {
    const found =
      (await journal.withBackup(document.path, async backup => {
        const entry = await this.disk.lstat(backup);
        if (entry === undefined) throw new Error(`the original of ${document.path} is gone from ${backup}`);
        // A document that is a link is not followed (the root never does): it cannot be proved to be what the change was
        // composed against, so the write is refused rather than guessed at.
        if (entry.kind !== 'file') {
          throw new Error(
            `refusing to write ${document.path}: what is there is not a regular file, so it cannot be compared with what this change was composed against`,
          );
        }
        return sha256(await this.readWholeBytes(backup));
      })) ?? ABSENT_DOCUMENT_REVISION;
    if (found === document.expect) return;
    throw new Error(
      `refusing to write ${document.path}: it is not what this change was composed against, so applying would discard the newer version`,
    );
  }

  /** Validate the published record before preview returns or apply performs its first write. */
  private async preflightPlan(plan: FleetApplyPlan): Promise<void> {
    FleetManifestSchema.parse(plan.manifest);
    await this.assertWritablePath(plan.manifestPath);
  }

  /** Validate every write before apply performs its first one. */
  private async preflightApply(plan: FleetApplyPlan, documents: readonly FleetDocumentWrite[]): Promise<void> {
    await this.preflightPlan(plan);
    const sharedHistory = await this.previewSharedHistory(plan);
    this.assertNoSharedHistoryRefusals(sharedHistory);
    for (const document of documents) await this.assertWritablePath(document.path);
    for (const operation of plan.operations) await this.assertOperationWritable(operation);
    // Reading every input here — not at the operation that consumes it — is what turns a whole class of mid-apply
    // failures into a refusal that never touched the host.
    await this.previewOperations(plan.operations, sharedHistory);
    await this.validateOperationInputs(plan.operations, documents);
  }

  /**
   * Prove every source an operation will read is present and usable. Nothing is written and nothing is destroyed, so a
   * configuration naming a missing asset, a source this plugin may not read or an unparseable settings layer is refused
   * with the host exactly as it was (S43: a component source in the daemon's home is refused here, and again at the copy).
   *
   * A source THIS APPLY WRITES is proved from the document rather than from the disk: documents are written first and
   * inside the same boundary, so by the time the operation runs the file is there.
   */
  private async validateOperationInputs(
    operations: readonly FleetWriteOperation[],
    documents: readonly FleetDocumentWrite[],
  ): Promise<void> {
    const pending = new Map(documents.map(document => [path.resolve(document.path), document.content]));
    // A folder a document of this apply lands in is there by the time the operation runs too.
    const pendingFolders = new Set<string>();
    for (const written of pending.keys()) {
      for (let folder = path.dirname(written); !pendingFolders.has(folder); folder = path.dirname(folder)) {
        pendingFolders.add(folder);
      }
    }
    for (const operation of operations) {
      // A LINK IS CHECKED EXACTLY LIKE A COPY, and it has to be checked HERE rather than left to the write: a link to
      // nothing is created perfectly happily, so the apply would report success and the harness would find nothing.
      if (operation.kind === 'copy' || operation.kind === 'symlink') {
        // A credential link is the one declared exception: an empty slot's file does not exist until somebody signs in,
        // and the harness writes it through the link. It is still held to the folders a link may lead into.
        const dangling = operation.kind === 'symlink' && operation.dangling === true;
        const source = path.resolve(operation.source);
        const writtenHere = pending.has(source) || pendingFolders.has(source);
        if (operation.kind === 'symlink') await this.disk.checkLinkTarget(source, dangling || writtenHere);
        else if (writtenHere) this.disk.assertServed(source);
        else await this.disk.assertSource(source);
        continue;
      }
      if (operation.kind !== 'settings') continue;
      for (const layer of operation.layers) {
        if (layer.from === 'inline') continue;
        const written = pending.get(path.resolve(layer.path));
        parseSettings(written ?? (await this.disk.readSourceText(layer.path)), operation.format);
      }
    }
  }

  /** A partly observed history request must refuse before any ordinary or history mutation lands. */
  private assertNoSharedHistoryRefusals(previews: FleetApplyPreview['sharedHistory']): void {
    for (const preview of previews) {
      const refusals = preview.refusals;
      if (refusals.length === 0) continue;
      throw new Error(
        `refusing to pool ${preview.kind} history while ${refusals.length} account home(s) cannot be read: ${refusals
          .map((refusal: HistoryRefusal) => `${refusal.account} (${refusal.home}): ${refusal.reason}`)
          .join('; ')}`,
      );
    }
  }

  private async assertOperationWritable(operation: FleetWriteOperation): Promise<void> {
    await this.assertWritablePath(operation.path, traversesDestination(operation));
  }

  /**
   * Every operation the plan will perform, after checking each destination is inside the fleet folder. A destination
   * represented by a refused account home is kept visible, never inspected: shared-history preview turns an
   * out-of-root account home into structured, renderable evidence.
   */
  private async previewOperations(
    operations: readonly FleetWriteOperation[],
    sharedHistory: FleetApplyPreview['sharedHistory'],
  ): Promise<readonly FleetWriteOperation[]> {
    const refusedHomes = sharedHistory.flatMap(preview =>
      preview.refusals.map((refusal: HistoryRefusal) => refusal.home),
    );
    const previewed: FleetWriteOperation[] = [];
    for (const operation of operations) {
      const pathWritable = this.isWritablePath(operation.path);
      if (!pathWritable && !this.isRepresentedByRefusedHome(operation.path, refusedHomes)) {
        throw new Error(`refusing to write outside configured fleet roots: ${operation.path}`);
      }
      previewed.push(operation);
    }
    return previewed;
  }

  private isRepresentedByRefusedHome(target: string, refusedHomes: readonly string[]): boolean {
    const resolved = path.resolve(target);
    return refusedHomes.some(home => {
      const relative = path.relative(path.resolve(home), resolved);
      return (
        relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
      );
    });
  }

  private async previewSharedHistory(plan: FleetApplyPlan): Promise<FleetApplyPreview['sharedHistory']> {
    if ((plan.sharedHistoryRequests?.length ?? 0) === 0) return [];
    const pooling = this.sharedHistoryPooling();
    const previews = [];
    for (const request of plan.sharedHistoryRequests ?? []) {
      try {
        previews.push(await pooling.preview(request));
      } catch (error) {
        // A migration this host cannot make safely is left out of the plan, not a reason to refuse the apply.
        if (!pooling.isUnavailable(error)) throw error;
      }
    }
    return previews;
  }

  private sharedHistoryPooling(): SharedHistoryPooling {
    if (this.sharedHistory === undefined) {
      throw new Error('shared-history operations were planned without a shared-history filesystem adapter');
    }
    return this.sharedHistory;
  }

  /**
   * A path is writable when it is the fleet folder or below it, by name; the root then refuses a link on the way at
   * every call. The fleet folder is inside itself: the one directory every first run has to create.
   */
  private async assertWritablePath(target: string, _followFinalComponent = false): Promise<void> {
    if (!this.isWritablePath(target)) {
      throw new Error(`refusing to write outside configured fleet roots: ${target}`);
    }
  }

  private isWritablePath(target: string): boolean {
    return this.disk.contains(path.resolve(target));
  }

  /** Returns pruned names. */
  private async applyOperation(
    operation: FleetWriteOperation,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<readonly string[]> {
    if (operation.kind === 'directory') {
      await journal.captureDirectory(operation.path, operation.mode);
      await this.disk.makeFolder(operation.path, operation.mode ?? DEFAULT_FOLDER_MODE);
      // The fleet folder itself is made by the kernel at the mode the root keeps; its own mode is not the plan's to set.
      if (operation.mode !== undefined && path.resolve(operation.path) !== this.disk.directory) {
        await this.disk.setMode(operation.path, operation.mode);
      }
      return [];
    }

    if (operation.kind === 'prune') {
      return await this.prune(operation.path, operation.marker, new Set(operation.keep), journal, state);
    }

    if (operation.kind === 'prune-directory') {
      if (operation.only !== undefined) {
        await this.retireEntries(
          operation.path,
          operation.only,
          new Set(operation.keep),
          operation.record,
          journal,
          state,
          operation.ownLinksUnder,
        );
      } else if (operation.recordedAs !== undefined && operation.record !== undefined) {
        await this.retireRecorded(
          operation.path,
          operation.recordedAs,
          new Set(operation.keep),
          operation.record,
          journal,
          state,
          operation.ownLinksUnder,
        );
      } else await this.pruneDirectory(operation.path, new Set(operation.keep), journal);
      // Deliberately no names: the caller collects what it reports as pruned WRAPPERS, and a removed skill item is not
      // one. What was removed is visible where a person decides — the dry run states the directory and the keep set.
      return [];
    }

    if (operation.kind === 'settings') {
      await journal.captureDirectory(path.dirname(operation.path));
      const left =
        operation.onePair === undefined
          ? await this.leavesFile(operation, state)
          : await this.leavesHome(operation, operation.onePair, journal, state);
      if (left) return [];
      // Clear the path only when this batch already owned it. After a fresh capture the path is empty, and anything
      // that has appeared since belongs to somebody else — the exclusive create then fails rather than silently
      // replacing their file.
      if (!(await journal.capture(operation.path))) await this.removeEntry(operation.path);
      // Resolved from what the capture moved aside, not from the live path before it: the backup cannot change under
      // this read, so the keys folded in are exactly the keys that were there when this operation took ownership.
      const existing = operation.preserveExisting
        ? await journal.withBackup(
            operation.path,
            async backup => await this.readExistingSettings(backup, operation.format),
          )
        : undefined;
      // A link at a settings file is somebody's (a home-manager link, a dotfile manager's): the merge cannot be written
      // through it, and replacing it would cost them the link. It is put back, and the apply says nothing was written.
      if (existing?.kind === 'link' || existing?.kind === 'oversized') {
        await journal.keep(operation.path);
        state.skipped.push({
          path: operation.path,
          reason: `${path.basename(operation.path)} ${existing.kind === 'link' ? 'is a link Ferretry did not make' : 'exceeds the read limit'}; Ferretry left it, so nothing was written to it`,
        });
        return [];
      }
      const content = await this.resolveSettings(existing?.settings, operation.format, operation.layers, {
        replaceKeys: operation.replaceKeys ?? [],
        priorMembers: operation.priorMembers ?? {},
        addsUp: operation.addsUp ?? [],
        path: operation.path,
        ...(operation.record === undefined ? {} : { record: operation.record }),
        ...(operation.onePair === undefined ? {} : { onePair: operation.onePair }),
        ...(existing === undefined ? {} : { before: existing.text }),
        journal,
        state,
      });
      await this.writeFileAtomically(operation.path, content, operation.mode);
      if (operation.onePair !== undefined) await this.clearMark(operation.onePair, journal);
      return [];
    }

    await journal.captureDirectory(path.dirname(operation.path));
    await this.disk.makeFolder(path.dirname(operation.path), DEFAULT_FOLDER_MODE);
    await this.writeEntry(operation, journal, state);
    return [];
  }

  /** Removes the entry at `target` — a file, a link or a tree — never following a link. */
  private async removeEntry(target: string): Promise<void> {
    if ((await this.disk.lstat(target)) !== undefined) await this.disk.remove(target);
  }

  /** What is at `target` now, the leaf not followed, as a record can vouch for it; `undefined` when nothing is. */
  private async observe(target: string): Promise<Observed | undefined> {
    const found = await this.disk.lstat(target);
    if (found === undefined) return undefined;
    if (found.kind === 'directory') return { kind: 'dir', stamp: await this.stampTree(target) };
    if (found.kind === 'symlink') {
      // The root cannot read where a link leads, so a link is vouched for by WHICH link it is: the object, its size and
      // the time it was made. Swapped for another link, even one to the same place, it is a different one.
      const identity = await this.disk.identity(target);
      return identity === undefined
        ? { kind: 'other' }
        : { kind: 'link', stamp: `${identity}:${found.size}:${found.modified}` };
    }
    if (found.kind !== 'file') return { kind: 'other' };
    try {
      return { kind: 'file', hash: sha256(await this.readWholeBytes(target)) };
    } catch {
      // Too big or unreadable is not provably the plan's own.
      return { kind: 'other' };
    }
  }

  /** The record as the previous apply left it, read once per apply. */
  /** Whether the link at `target` leads, every hop resolved, into `folder` — and so into something Ferretry itself keeps. */
  private async leadsInto(target: string, folder: string | undefined): Promise<boolean> {
    if (folder === undefined) return false;
    const [real, store] = [await this.disk.realPath(target), await this.disk.realPath(folder)];
    if (real === undefined || store === undefined) return false;
    const below = path.relative(store, real);
    return below !== '' && !below.startsWith(`..${path.sep}`) && below !== '..' && !path.isAbsolute(below);
  }

  private async recordView(record: string, state: ApplyState): Promise<RecordView> {
    const known = state.records.get(record);
    if (known !== undefined) return known;
    const view = await this.readRecord(record);
    state.records.set(record, view);
    return view;
  }

  private decline(state: ApplyState, record: string, key: string): void {
    const names = state.declined.get(record) ?? new Set<string>();
    names.add(key);
    state.declined.set(record, names);
  }

  /**
   * THE ONE GATE in front of a removal or a replacement in a runtime home. The entry at `target` is moved aside FIRST —
   * one atomic step, after which nobody can change it — and then judged: is the entry that was captured provably the one
   * the record of THIS runtime says Ferretry wrote there? If so it stays captured, and the caller removes or replaces it.
   * If not it is put back untouched, named as skipped, and the sentence is answered. Nothing there is not a refusal.
   *
   * @param why `write`: something is about to take its place. `remove`: nothing is.
   */
  private async takeName(
    target: string,
    rule: UnlessUnrecorded,
    why: 'write' | 'remove',
    journal: MutationJournal,
    state: ApplyState,
    ownLinksUnder?: string,
  ): Promise<{ readonly taken: true; readonly own: boolean } | { readonly taken: false }> {
    // A name this batch already captured holds this batch's own work.
    if (!(await journal.capture(target))) return { taken: true, own: true };
    const ownLinks = rule.ownLinksUnder ?? ownLinksUnder;
    const found = await journal.withBackup(target, async backup => {
      const observed = await this.observe(backup);
      if (observed === undefined) throw new Error(`the original of ${target} is gone from ${backup}`);
      return { observed, intoStore: observed.kind === 'link' && (await this.leadsInto(backup, ownLinks)) };
    });
    if (found === undefined) return { taken: true, own: false };
    const seen = found.observed;
    const record = await this.recordView(rule.record, state);
    // A link no record fingerprinted (the record is from before links were) is still Ferretry's when it leads into the
    // folder only Ferretry fills. It is claimed once, and the record this apply writes stamps it.
    const unstampedLink = seen.kind === 'link' && record.withoutLinks && found.intoStore;
    // One of Ferretry's fixed names: a regular file there is its own whatever its bytes, and nothing else is.
    const fixedName = rule.byName === true ? (seen.kind === 'file' ? 'ours' : 'unrecorded') : undefined;
    const verdict = fixedName ?? (unstampedLink ? 'ours' : verdictOf(record, rule.key, seen));
    if (verdict === 'ours') return { taken: true, own: false };
    await journal.keep(target);
    this.decline(state, rule.record, rule.key);
    state.skipped.push({ path: target, reason: leftReason(path.basename(target), seen, verdict, why) });
    return { taken: false };
  }

  /** A link, a copy or a file, written into its folder. */
  private async writeEntry(
    operation: Extract<FleetWriteOperation, { readonly kind: 'symlink' | 'copy' | 'file' }>,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<void> {
    const rule = operation.unlessUnrecorded;
    if (operation.kind === 'symlink') {
      if (rule !== undefined) {
        const taken = await this.takeName(operation.path, rule, 'write', journal, state);
        if (!taken.taken) return;
        if (taken.own) await this.removeEntry(operation.path);
      } else if (!(await journal.capture(operation.path))) await this.removeEntry(operation.path);
      // Asked again at the write: what the link leads to is read later by the harness, so this is the last moment the
      // daemon can refuse it. Nothing is read here: a credential link is the planner's own and leads into a home.
      await this.disk.linkTo(operation.path, operation.source, operation.dangling === true);
      const seen = await this.observe(operation.path);
      if (seen !== undefined) state.written.set(operation.path, seen);
      return;
    }

    if (operation.kind === 'copy') {
      // Profile assets may be files or directories. Built beside the destination, so publishing never crosses a device,
      // and staging is what keeps a half-copied tree from ever being live: the copy either completes into the staged
      // name or fails there, and the destination survives untouched either way.
      const staged = path.join(path.dirname(operation.path), `${STAGE_PREFIX}${randomUUID()}`);
      try {
        // The root reads each file through a checked descriptor (a source swapped for a link copies nothing), refuses a
        // folder holding a sign-in file (S144), and serves only the folders a plugin may declare (S43).
        const { kind, left } = await this.disk.copyInto(operation.source, staged, 0o600);
        // A template linked out of a read-only store copies as 0444; force the copied root writable so a harness can
        // rewrite a file it owns. Directories remain private to the account.
        await this.disk.setMode(staged, operation.mode ?? (kind === 'directory' ? 0o700 : 0o644));
        await this.publishCopy(staged, operation.path, rule, journal, state);
        // Named in the outcome of a committed apply: what the copy could not carry is missing from the destination.
        state.skipped.push(
          ...left.map(entry => ({ path: path.join(operation.path, entry.path), reason: entry.reason })),
        );
      } finally {
        await discardQuietly(this.disk, staged);
      }
      return;
    }

    if (operation.recordsMaterialised === true) {
      const content = await this.recordContent(operation, journal, state);
      if (content === undefined) return;
      await this.writeFileAtomically(operation.path, content, operation.mode);
      return;
    }
    if (rule !== undefined) {
      if (!(await this.takeName(operation.path, rule, 'write', journal, state)).taken) return;
    } else await journal.capture(operation.path);
    await this.writeFileAtomically(operation.path, operation.content, operation.mode);
    state.written.set(operation.path, { kind: 'file', hash: sha256Text(operation.content) });
  }

  /**
   * The text of the record this apply leaves, or `undefined` when what is at the record's name is not a record (it is put
   * back untouched and named): a record replaces a record and nothing else. The text is the plan's, without what this
   * apply declined to write, with fingerprints from private staged copies or planned file bytes. A concurrent writer's
   * entries can never become ownership evidence just because they arrived before this record was written.
   */
  private async recordContent(
    operation: Extract<FleetWriteOperation, { readonly kind: 'file' }>,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<string | undefined> {
    if (await journal.capture(operation.path)) {
      // Ferretry's own fixed name: a regular file there is a record (or what is left of one) whatever its bytes. A link or
      // a folder is somebody's, and stays.
      const isFile = await journal.withBackup(
        operation.path,
        async backup => (await this.disk.lstat(backup))?.kind === 'file',
      );
      if (isFile === false) {
        await journal.keep(operation.path);
        state.skipped.push({
          path: operation.path,
          reason: `${path.basename(operation.path)} is not Ferretry's record; Ferretry left it, so nothing in this home is tracked`,
        });
        return undefined;
      }
    }
    const parsed = MaterialisedRecordSchema.safeParse(safeJson(operation.content));
    if (!parsed.success) return operation.content;
    const declined = state.declined.get(operation.path) ?? new Set<string>();
    const home = path.dirname(path.dirname(operation.path));
    const entries: string[] = [];
    const hashes: Record<string, string> = {};
    const links: Record<string, string> = {};
    const dirs: string[] = [];
    const trees: Record<string, string> = {};
    for (const [target, seen] of state.written) {
      const key = path.relative(home, target);
      if (!parsed.data.entries.some(root => key === root || key.startsWith(`${root}/`)) || declined.has(key)) continue;
      if (seen.kind === 'other') continue;
      entries.push(key);
      if (seen.kind === 'file') hashes[key] = seen.hash;
      else if (seen.kind === 'link') links[key] = seen.stamp;
      else {
        dirs.push(key);
        if (seen.stamp !== undefined) trees[key] = seen.stamp;
      }
    }
    const members = state.members.get(operation.path) ?? {};
    // Always all four, even empty: a record without `links` or `members` is one from before they were kept, and is read as that.
    const record: MaterialisedRecord = { version: 1, entries: entries.sort(), hashes, links, dirs, trees, members };
    return `${JSON.stringify(record)}\n`;
  }

  /** Publish only our staged entries. An existing owned directory is refreshed one child at a time. */
  private async publishCopy(
    staged: string,
    target: string,
    rule: UnlessUnrecorded | undefined,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<void> {
    const planned = await this.observe(staged);
    if (planned === undefined) throw new Error(`the staged copy for ${target} disappeared`);
    const previous = rule === undefined ? NO_RECORD : await this.recordView(rule.record, state);
    if (
      rule !== undefined &&
      planned.kind === 'dir' &&
      (await this.disk.lstat(target))?.kind === 'directory' &&
      previous.dirs.has(rule.key) &&
      previous.trees[rule.key] !== undefined
    ) {
      const skippedBefore = state.skipped.length;
      const children = await this.disk.entries(staged);
      const keep = new Set(children.map(child => child.name));
      for (const child of children) {
        await this.publishCopy(
          path.join(staged, child.name),
          path.join(target, child.name),
          { record: rule.record, key: `${rule.key}/${child.name}` },
          journal,
          state,
        );
      }
      for (const child of await this.disk.entries(target)) {
        if (keep.has(child.name) || isMutationReservedName(child.name)) continue;
        await this.takeName(
          path.join(target, child.name),
          { record: rule.record, key: `${rule.key}/${child.name}` },
          'remove',
          journal,
          state,
        );
      }
      // A partial refresh must never stamp the owner's entries as ours. Keep only the earlier, proven whole-tree seal.
      state.written.set(
        target,
        state.skipped.length === skippedBefore ? planned : { kind: 'dir', stamp: previous.trees[rule.key] },
      );
      return;
    }
    if (rule !== undefined) {
      const taken = await this.takeName(target, rule, 'write', journal, state);
      if (!taken.taken) return;
      if (taken.own) await this.removeEntry(target);
    } else if (!(await journal.capture(target))) await this.removeEntry(target);
    // Both ownership evidence and rollback evidence are captured while the replacement is still private.
    const evidence = new Map<string, Observed>();
    await this.copyEvidence(staged, target, evidence);
    await journal.sealCopy(target, staged);
    await this.publish(staged, target);
    for (const [name, seen] of evidence) state.written.set(name, seen);
  }

  private async copyEvidence(staged: string, target: string, evidence: Map<string, Observed>): Promise<void> {
    const seen = await this.observe(staged);
    if (seen === undefined) throw new Error(`the staged copy for ${target} disappeared`);
    evidence.set(target, seen);
    if (seen.kind !== 'dir') return;
    for (const entry of await this.disk.entries(staged)) {
      await this.copyEvidence(path.join(staged, entry.name), path.join(target, entry.name), evidence);
    }
  }

  /**
   * One fingerprint of the whole folder at `directory`, so a runtime home can tell "the folder Ferretry copied" from "that
   * folder with something of the person's in it": a recorded folder NAME proves nothing about what is inside it today.
   * Every name below it, its kind, a file's bytes and permission bits, a link's size. Times are left out: a touched but
   * unchanged file is not an edit. A folder this cannot summarise whole (too many entries, a file too large or unreadable)
   * has NO stamp, and a folder with no stamp is never provably Ferretry's, so it is kept.
   */
  private async stampTree(directory: string): Promise<string | undefined> {
    const hasher = createHash('sha256');
    const budget = { left: MAX_STAMPED_ENTRIES };
    const fold = async (folder: string, prefix: string): Promise<boolean> => {
      const found = await this.disk.entries(folder);
      for (const entry of found.toSorted((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      )) {
        if (budget.left <= 0) return false;
        budget.left -= 1;
        const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
        if (entry.kind === 'directory') {
          hasher.update(`d ${relative}\n`);
          if (!(await fold(`${folder}/${entry.name}`, relative))) return false;
        } else if (entry.kind === 'file') {
          const digest = sha256(await this.readWholeBytes(`${folder}/${entry.name}`));
          hasher.update(`f ${relative} ${entry.mode & 0o777} ${digest}\n`);
        } else {
          hasher.update(`${entry.kind} ${relative} ${entry.size}\n`);
        }
      }
      return true;
    };
    try {
      if (!(await fold(directory, ''))) return undefined;
    } catch {
      return undefined;
    }
    return hasher.digest('hex');
  }

  /** A bounded root read truncates, so the extra byte is necessary even if a prior stat said the file would fit. */
  private async readWholeBytes(target: string): Promise<Uint8Array> {
    const bytes = await this.disk.readBytes(target, MAX_READ_BYTES + 1);
    if (bytes.length > MAX_READ_BYTES)
      throw new Error(`refusing to read a prefix of ${target}: exceeds the read limit`);
    return bytes;
  }

  /** The text of the regular file at `target`, read without following a link. */
  private async readRegularText(target: string, label: string): Promise<string | undefined> {
    const information = await this.disk.lstat(target);
    if (information === undefined) return undefined;
    if (information.kind !== 'file') throw new Error(`${label} must be a regular file: ${target}`);
    return new TextDecoder().decode(await this.readWholeBytes(target));
  }

  /**
   * Remove managed files in `directory` that nothing claims any more. Bounded twice: only direct children, and only
   * files whose text carries `marker`. A symlink, a subdirectory, or a file the user wrote by hand is never touched, so
   * an unrelated executable on the same `PATH` directory survives.
   */
  private async prune(
    directory: string,
    marker: string,
    keep: ReadonlySet<string>,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<readonly string[]> {
    if ((await this.disk.lstat(directory))?.kind !== 'directory') return [];
    const entries = await this.disk.entries(directory);
    const pruned: string[] = [];
    for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
      if (keep.has(entry.name)) continue;
      // A backup of a managed wrapper still carries the managed marker. Sweeping it away would destroy the only copy of
      // what this very batch may still need to put back.
      if (isMutationReservedName(entry.name)) continue;
      const target = path.join(directory, entry.name);
      if (entry.kind !== 'file') continue;
      // An unreadable file inside a directory the fleet created at 0700 is an anomaly, and swallowing it would leave a
      // stale wrapper on PATH with nothing said about it.
      const bytes = await this.disk.readBytes(target, MAX_READ_BYTES + 1);
      if (bytes.length > MAX_READ_BYTES) {
        state.skipped.push({ path: target, reason: 'exceeds the read limit; Ferretry left it untouched' });
        continue;
      }
      const content = new TextDecoder().decode(bytes);
      if (!content.includes(marker)) continue;
      await journal.capture(target);
      // The decision was made from the file as it was read; the capture moved aside the file as it is now. If something
      // replaced it in between, what was moved aside is not what this sweep agreed to remove — so the apply fails here
      // and the rollback decides.
      if (!(await this.stillCarries(journal, target, marker))) {
        throw new Error(`refusing to prune ${target}: it changed between being read and being removed`);
      }
      pruned.push(entry.name);
    }
    return pruned;
  }

  /**
   * Empty a directory the fleet materialized entry by entry of everything this plan did not put there. Bounded to direct
   * children and to the keep list, and — unlike {@link prune} — it removes directories as well as files, because the
   * entries here ARE directories: one skill item is a tree. Removal goes through the journal, so a later failure puts
   * each swept entry back exactly where it was.
   */
  private async pruneDirectory(directory: string, keep: ReadonlySet<string>, journal: MutationJournal): Promise<void> {
    if ((await this.disk.lstat(directory))?.kind !== 'directory') return;
    for (const entry of (await this.disk.entries(directory)).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      if (keep.has(entry.name)) continue;
      // A backup or staging name belongs to this very batch; sweeping one away would destroy the only copy of what a
      // rollback needs to put back.
      if (isMutationReservedName(entry.name)) continue;
      await journal.capture(path.join(directory, entry.name));
    }
  }

  /**
   * Remove the named direct children of a directory the plan shares with the harness and the person, each only when it
   * is provably the plan's own (see {@link takeName}). Anything else stays, and is named: a regular file or a folder, but
   * also a link — a link is no more the plan's than a file is.
   */
  private async retireEntries(
    directory: string,
    only: readonly string[],
    keep: ReadonlySet<string>,
    record: string | undefined,
    journal: MutationJournal,
    state: ApplyState,
    ownLinksUnder?: string,
  ): Promise<void> {
    if ((await this.disk.lstat(directory))?.kind !== 'directory') return;
    for (const entry of only) {
      if (keep.has(entry) || isMutationReservedName(entry) || !isSingleComponent(entry)) continue;
      const target = path.join(directory, entry);
      if ((await this.disk.lstat(target)) === undefined) continue;
      // With no record there is nothing to prove an entry by: a rule that names a record nobody wrote reads as empty.
      await this.takeName(target, { record: record ?? '', key: entry }, 'remove', journal, state, ownLinksUnder);
    }
  }

  private async readRecord(record: string): Promise<RecordView> {
    if (record === '') return NO_RECORD;
    let document: string | undefined;
    try {
      document = await this.readRegularText(record, 'materialised record');
    } catch {
      return NO_RECORD;
    }
    if (document === undefined) return NO_RECORD;
    const parsed = MaterialisedRecordSchema.safeParse(safeJson(document));
    if (!parsed.success) return NO_RECORD;
    return {
      entries: new Set(parsed.data.entries),
      hashes: parsed.data.hashes ?? {},
      links: parsed.data.links ?? {},
      dirs: new Set(parsed.data.dirs ?? []),
      trees: parsed.data.trees ?? {},
      members: parsed.data.members ?? {},
      withoutLinks: parsed.data.links === undefined,
      withoutMembers: parsed.data.members === undefined,
    };
  }

  /**
   * Sweep a directory the person and the harness add to as well (the skills folder, the state folder): remove only the
   * children the previous apply's record names as `<recordedAs>/<child>` and that are still what it recorded. Anything
   * else that is not kept stays, and is named.
   */
  private async retireRecorded(
    directory: string,
    recordedAs: string,
    keep: ReadonlySet<string>,
    record: string,
    journal: MutationJournal,
    state: ApplyState,
    ownLinksUnder?: string,
  ): Promise<void> {
    if ((await this.disk.lstat(directory))?.kind !== 'directory') return;
    for (const entry of (await this.disk.entries(directory)).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      if (keep.has(entry.name) || isMutationReservedName(entry.name)) continue;
      // A record names a child by its path from the runtime home: the state folder's own children are `<recordedAs>/<child>`.
      await this.takeName(
        path.join(directory, entry.name),
        { record, key: `${recordedAs}/${entry.name}` },
        'remove',
        journal,
        state,
        ownLinksUnder,
      );
    }
  }

  private async stillCarries(journal: MutationJournal, target: string, marker: string): Promise<boolean> {
    const carries = await journal.withBackup(target, async backup => {
      if ((await this.disk.lstat(backup))?.kind !== 'file') return false;
      return new TextDecoder().decode(await this.readWholeBytes(backup)).includes(marker);
    });
    return carries ?? false;
  }

  /** `existing` is the destination's own settings as the capture moved them aside, to fold in as the base layer. */
  private async resolveSettings(
    existing: SettingsObject | undefined,
    format: SettingsFormat,
    layers: readonly SettingsLayerSource[],
    options: {
      readonly replaceKeys: readonly string[];
      readonly priorMembers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
      readonly addsUp: readonly (readonly string[])[];
      readonly path: string;
      readonly record?: string;
      readonly onePair?: HomePair;
      /** The file as it stood, word for word. */
      readonly before?: string;
      readonly journal: MutationJournal;
      readonly state: ApplyState;
    },
  ): Promise<string> {
    const previous = options.record === undefined ? NO_RECORD : await this.recordView(options.record, options.state);
    const { merged, planned } = await this.layered(existing, format, layers, { ...options, members: previous.members });
    const before = { standing: existing ?? {}, members: previous.members };
    this.recordMembers(options.record, listMembers(planned, options.addsUp, hashOf, before), options.state);
    if (options.onePair !== undefined) {
      const sources = { standing: existing ?? {}, planned, merged };
      return serializeSettings(await this.besideLogin(options.onePair, sources, previous, options), format);
    }
    if (options.replaceKeys.length === 0) return serializeSettings(merged, format);
    const { result, written } = this.folded(existing, merged, previous, options);
    this.recordMembers(options.record, written, options.state);
    return serializeSettings(result, format);
  }

  /** The maps the plan fills member by member, over what stands: what becomes of the file, and the members that are the plan's. */
  private folded(
    existing: SettingsObject | undefined,
    merged: SettingsObject,
    previous: RecordView,
    options: {
      readonly replaceKeys: readonly string[];
      readonly priorMembers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
      readonly path: string;
      readonly state: Pick<ApplyState, 'skipped'>;
    },
  ): { readonly result: SettingsObject; readonly written: Readonly<Record<string, string>> } {
    const written: Record<string, string> = {};
    const result: Record<string, unknown> = { ...merged };
    for (const key of options.replaceKeys) {
      const planned = merged[key];
      if (planned === undefined) continue;
      const current = existing?.[key];
      if (!isPlainRecord(planned) || (current !== undefined && !isPlainRecord(current))) {
        // Not a map on one side: there is nothing to fold member by member, so the person's value stands.
        if (current !== undefined) {
          result[key] = current;
          options.state.skipped.push({
            path: options.path,
            reason: `${key} is not what Ferretry writes there; Ferretry left it`,
          });
        }
        continue;
      }
      const owner = current ?? {};
      const former = options.priorMembers[key] ?? {};
      // A record from before members were recorded cannot say which members Ferretry wrote — the old code replaced the whole
      // map. A member EQUAL to what the plan writes now, or to what an earlier plan would have written, is provably its own
      // and is claimed (and recorded below); any other stays and is named, once, because the record now has `members`.
      const ours = (name: string, value: unknown): boolean => {
        const recorded = previous.members[`${key}.${name}`];
        if (recorded !== undefined) return recorded === sha256Text(stableJson(value));
        if (!previous.withoutMembers) return false;
        const proof = name in planned ? planned[name] : former[name];
        return proof !== undefined && stableJson(proof) === stableJson(value);
      };
      const out: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(owner)) {
        // A member Ferretry wrote, unchanged, that the plan no longer has: it goes. Every other member of the person's stays.
        if (ours(name, value) && !(name in planned)) continue;
        if (previous.withoutMembers && !(name in planned) && !ours(name, value)) {
          options.state.skipped.push({
            path: options.path,
            reason: `${key} "${name}" may have been put there by an older Ferretry, which cannot be proved; Ferretry left it`,
          });
        }
        out[name] = value;
      }
      for (const [name, value] of Object.entries(planned)) {
        const present = name in owner;
        if (present && !ours(name, owner[name])) {
          options.state.skipped.push({
            path: options.path,
            reason: `${key} "${name}" was not put there by Ferretry, or was edited since; Ferretry left it`,
          });
          continue;
        }
        out[name] = value;
        written[`${key}.${name}`] = sha256Text(stableJson(value));
      }
      result[key] = out;
    }
    return { result, written };
  }

  private recordMembers(
    record: string | undefined,
    members: Readonly<Record<string, string>>,
    state: ApplyState,
  ): void {
    if (record !== undefined) state.members.set(record, { ...state.members.get(record), ...members });
  }

  /** What the plan says for a settings file, alone and over what stands there. A map filled member by member (`replaceKeys`) is not merged. */
  private async layered(
    existing: SettingsObject | undefined,
    format: SettingsFormat,
    layers: readonly SettingsLayerSource[],
    {
      replaceKeys = [],
      addsUp = [],
      members,
    }: {
      readonly replaceKeys?: readonly string[];
      readonly addsUp?: readonly (readonly string[])[];
      readonly members: RecordView['members'];
    },
  ): Promise<{ readonly merged: SettingsObject; readonly planned: SettingsObject }> {
    const ours: SettingsObject[] = [];
    for (const layer of layers) {
      ours.push(
        layer.from === 'inline'
          ? layer.settings
          : parseSettings(await this.disk.readSourceText(path.resolve(layer.path)), format),
      );
    }
    const standing =
      existing === undefined
        ? []
        : [Object.fromEntries(Object.entries(existing).filter(([key]) => !replaceKeys.includes(key)))];
    const planned = mergeSettingsLayers(ours);
    const merged = mergeSettingsLayers([...standing, ...ours]);
    return { merged: withOwnEntries(merged, { standing: existing ?? {}, planned, members }, addsUp, hashOf), planned };
  }

  /** The rule of a harness, asked at the write. Without it nobody can say which line would take a key away: nothing is written. */
  private pairOf({ harness }: HomePair): KitOnePair {
    const pair = this.onePair(harness);
    if (pair === undefined)
      throw new Error(`the settings of ${harness} could not be checked against its login; try again`);
    return pair;
  }

  /** What the plan makes of a home's settings file, from a read of it where it stands. */
  private async homeNow(operation: Extract<FleetWriteOperation, { kind: 'settings' }>, onePair: HomePair) {
    const found = await this.readExistingSettings(operation.path, operation.format);
    if (found?.kind === 'link' || found?.kind === 'oversized') return undefined;
    const standing = found?.settings ?? {};
    const { members } = await this.readRecord(operation.record ?? '');
    const made = await this.layered(found?.settings, operation.format, operation.layers, { ...operation, members });
    const home = homeBesideLogin(
      this.pairOf(onePair),
      onePair,
      { standing, ...made },
      (name, value) => members[`${HOME_LINE}${name}`] === sha256Text(stableJson(value)),
    );
    const stands = found !== undefined && stableJson(home.settings) === stableJson(standing);
    const lists = listMembers(made.planned, operation.addsUp ?? [], hashOf, { standing, members });
    return { ...home, stands, members, lists };
  }

  private recordLines(record: string | undefined, lines: Readonly<Record<string, unknown>>, state: ApplyState): void {
    const written = Object.entries(lines).map(([name, value]) => [`${HOME_LINE}${name}`, hashOf(value)]);
    this.recordMembers(record, Object.fromEntries(written), state);
  }

  /**
   * Whether a home's settings file is left as it is, not a byte of it touched: it says already what the plan says, or it holds an address or
   * a key and may not be written now. Then a mark stays beside it, and its launch file has the home settled first.
   *
   * The mark is set BEFORE the look for windows: a launch file shows itself before it looks for the mark, so one that starts now is seen
   * here, or it finds the mark. An apply that dies in between leaves the mark, and the next start settles the home.
   */
  private async leavesHome(
    operation: Extract<FleetWriteOperation, { kind: 'settings' }>,
    onePair: HomePair,
    journal: MutationJournal,
    state: ApplyState,
  ): Promise<boolean> {
    const now = await this.homeNow(operation, onePair);
    // A link or a file past the read limit is never written over, open window or not: the write itself leaves it and says so.
    if (now === undefined) return false;
    if (!now.doubt && !now.holdsPair && !(now.stands && (await this.modeStands(operation)))) return false;
    const mark = waitingMarkOf(onePair.home);
    if (now.stands && !now.doubt) {
      this.recordLines(operation.record, now.planned, state);
      this.recordMembers(operation.record, now.lists, state);
      if (now.lines.kept.length > 0) state.homeLines.set(operation.path, now.lines);
      await this.clearMark(onePair, journal);
      return true;
    }
    if ((await this.disk.lstat(mark)) === undefined) {
      const from = journal.beginOperation();
      await journal.captureDirectory(path.dirname(mark));
      await this.disk.makeFolder(path.dirname(mark), DEFAULT_FOLDER_MODE);
      await journal.capture(mark);
      await this.disk.create(mark, Buffer.from(''), PRIVATE_FILE_MODE);
      // Known as this apply's own from here on: a write that fails next takes it back.
      await journal.sealOperation(from);
    }
    if (!now.doubt && (await this.windows.look(onePair)).now === 'none') return false;
    // The lines that wait are still the ones an earlier apply wrote.
    if (operation.record !== undefined) {
      const ours = Object.entries(now.members).filter(([name]) =>
        [HOME_LINE, LIST_LINE].some(line => name.startsWith(line)),
      );
      this.recordMembers(operation.record, Object.fromEntries(ours), state);
    }
    state.homeLines.set(operation.path, { takenOut: [], kept: [], waits: now.doubt ? 'doubt' : 'window' });
    return true;
  }

  /** Nothing waits in this home any more. */
  private async clearMark({ home }: HomePair, journal: MutationJournal): Promise<void> {
    const mark = waitingMarkOf(home);
    if (!(await journal.capture(mark))) await this.removeEntry(mark);
  }

  /** How one home stands against a plan, for its launch file's question; `marked`: an earlier apply left something waiting. */
  async homeStanding(plan: FleetApplyPlan, home: string): Promise<HomeStanding> {
    const marked = (await this.disk.lstat(waitingMarkOf(home))) !== undefined;
    for (const operation of plan.operations) {
      if (operation.kind !== 'settings' || operation.onePair?.home !== home) continue;
      const now = await this.homeNow(operation, operation.onePair).catch(() => undefined);
      if (now === undefined) return { lines: 'unread', marked };
      return { lines: now.doubt ? 'doubt' : now.holdsPair && !now.stands ? 'move' : 'stand', marked };
    }
    return { lines: 'stand', marked };
  }

  /** What {@link FleetProvisioner.homesStand} asks. Nothing is written, and a file nobody can judge counts as standing: an apply leaves it. */
  async homesStand(plan: FleetApplyPlan): Promise<boolean> {
    for (const operation of plan.operations) {
      const stands =
        operation.kind === 'settings'
          ? await this.settingsStand(operation).catch(() => true)
          : operation.kind === 'file' && operation.recordsMaterialised === true
            ? await this.recordStands(operation)
            : operation.kind === 'file' || operation.kind === 'symlink' || operation.kind === 'copy'
              ? await this.entryStands(operation)
              : true;
      if (!stands) return false;
    }
    return true;
  }

  private async settingsStand(operation: Extract<FleetWriteOperation, { kind: 'settings' }>): Promise<boolean> {
    const found = await this.readExistingSettings(operation.path, operation.format);
    if (found?.kind === 'link' || found?.kind === 'oversized') return true;
    const record = await this.readRecord(operation.record ?? '');
    const { planned, stands } = await this.fileNow(operation, found?.settings, record);
    if (!listsRecorded(record.members, planned, operation.addsUp ?? [], hashOf)) return false;
    if (operation.onePair === undefined) return stands;
    const now = await this.homeNow(operation, operation.onePair);
    return now === undefined || now.doubt || now.stands;
  }

  /** What the plan makes of a settings file that holds no login's line, and what is the plan's in it. Nothing is written. */
  private async fileNow(
    operation: Extract<FleetWriteOperation, { kind: 'settings' }>,
    standing: SettingsObject | undefined,
    record: RecordView,
  ) {
    const { addsUp = [], replaceKeys = [], priorMembers = {} } = operation;
    const { members } = record;
    const { merged, planned } = await this.layered(standing, operation.format, operation.layers, {
      replaceKeys,
      addsUp,
      members,
    });
    const skipped: ApplyState['skipped'] = [];
    const asked = { replaceKeys, priorMembers, path: operation.path, state: { skipped } };
    const { result, written } = this.folded(standing, merged, record, asked);
    const lists = listMembers(planned, addsUp, hashOf, { standing: standing ?? {}, members });
    const stands = standing !== undefined && stableJson(result) === stableJson(standing);
    return { planned, stands, skipped, members: { ...lists, ...written } };
  }

  /**
   * Whether a settings file holds already what the plan makes of it, and so is not touched: taken aside and made anew it would be gone for a
   * moment, for a harness that reads or writes it right then. What is the plan's in it is recorded all the same, or the next apply would
   * take it for the person's. A file nobody can read is not judged here: the write refuses it.
   */
  private async leavesFile(
    operation: Extract<FleetWriteOperation, { kind: 'settings' }>,
    state: ApplyState,
  ): Promise<boolean> {
    // Written without what stands there, a key too many would have to go: that is the write's to do.
    if (!operation.preserveExisting || !(await this.modeStands(operation))) return false;
    const found = await this.readExistingSettings(operation.path, operation.format).catch(() => undefined);
    if (found?.kind !== 'settings') return false;
    const record = operation.record === undefined ? NO_RECORD : await this.recordView(operation.record, state);
    const now = await this.fileNow(operation, found.settings, record);
    if (!now.stands) return false;
    this.recordMembers(operation.record, now.members, state);
    state.skipped.push(...now.skipped);
    return true;
  }

  private async modeStands({ path: target, mode }: { readonly path: string; readonly mode: number }): Promise<boolean> {
    const found = await this.disk.lstat(target);
    return found?.kind === 'file' && found.mode === mode;
  }

  /** Whether the record names nothing the plan has no more: such an entry still has to leave the home. */
  private async recordStands({
    path: target,
    content,
  }: {
    readonly path: string;
    readonly content: string;
  }): Promise<boolean> {
    const found = await this.disk.lstat(target);
    if (found === undefined) return false;
    const planned = MaterialisedRecordSchema.safeParse(safeJson(content));
    if (found.kind !== 'file' || !planned.success) return true;
    // The record of a copied folder names what is in it too.
    return [...(await this.readRecord(target)).entries].every(entry =>
      planned.data.entries.some(name => entry === name || entry.startsWith(`${name}/`)),
    );
  }

  /** Whether a file, a link or a copy of the plan is in the home, or what stands there is not Ferretry's to replace. */
  private async entryStands(
    operation: Extract<FleetWriteOperation, { kind: 'file' | 'symlink' | 'copy' }>,
  ): Promise<boolean> {
    const rule = operation.unlessUnrecorded;
    // A file outside the homes (a launch file, the ids) is asked for elsewhere.
    if (rule === undefined) return true;
    const seen = await this.observe(operation.path);
    if (seen === undefined) return false;
    if (operation.kind === 'symlink') {
      if (seen.kind === 'link' && (await this.leadTogether(operation.path, operation.source))) return true;
    } else {
      const wanted =
        operation.kind === 'file'
          ? sha256Text(operation.content)
          : // A folder that is copied is read whole only by an apply.
            await this.disk.readSourceText(operation.source).then(sha256Text, () => undefined);
      if (wanted === undefined || (seen.kind === 'file' && seen.hash === wanted)) return true;
    }
    if (rule.byName === true) return seen.kind !== 'file';
    return verdictOf(await this.readRecord(rule.record), rule.key, seen) !== 'ours';
  }

  private async leadTogether(link: string, source: string): Promise<boolean> {
    const [at, to] = [await this.disk.realPath(link), await this.disk.realPath(source)];
    // Where the source cannot be followed nobody can tell, and the link stands.
    return to === undefined || at === to;
  }

  /**
   * The home's settings without what does not count beside its login; what this apply wrote of such lines goes into the record. A line it
   * did not write may be the only place a key is kept, so the file goes aside as it stood before one is taken out.
   */
  private async besideLogin(
    onePair: HomePair,
    sources: Parameters<typeof homeBesideLogin>[2],
    previous: RecordView,
    {
      record,
      path: target,
      before,
      journal,
      state,
    }: {
      readonly record?: string;
      readonly path: string;
      readonly before?: string;
      readonly journal: MutationJournal;
      readonly state: ApplyState;
    },
  ): Promise<SettingsObject> {
    const member = (name: string): string => `${HOME_LINE}${name}`;
    const hash = (value: unknown): string => sha256Text(stableJson(value));
    const home = homeBesideLogin(
      this.pairOf(onePair),
      onePair,
      sources,
      (name, value) => previous.members[member(name)] === hash(value),
    );
    this.recordLines(record, home.planned, state);
    const { takenOut, kept } = home.lines;
    const copy =
      takenOut.length === 0 || before === undefined ? undefined : await this.keepSettings(target, before, journal);
    if (copy !== undefined)
      this.say?.(
        `took ${takenOut.join(', ')} out of ${target}: its login does not go there. The file as it was is kept at ${copy}`,
      );
    if (takenOut.length + kept.length > 0)
      state.homeLines.set(target, { ...home.lines, ...(copy === undefined ? {} : { copy }) });
    return home.settings;
  }

  /**
   * The settings file as it stood, beside itself, for its owner alone and under a name of its own: an earlier copy is never replaced. An
   * apply that fails takes the copy it made away again, for the file itself is put back.
   */
  private async keepSettings(target: string, before: string, journal: MutationJournal): Promise<string> {
    const copy = `${target}.before-${this.now().toISOString().replace(/[-:.]/gu, '')}`;
    if ((await this.disk.lstat(copy)) !== undefined)
      throw new Error(`refusing to replace ${copy}: it holds an earlier copy`);
    const mark = journal.beginOperation();
    await journal.capture(copy);
    // A copy that cannot be made refuses the apply: the line would be gone for good.
    await this.disk.create(copy, Buffer.from(before), 0o600);
    // Known as this apply's own at once: the very next write may be the one that fails.
    await journal.sealOperation(mark);
    return copy;
  }

  /**
   * The file the harness has been writing to, folded back in as the base layer so a re-apply keeps runtime keys. A link
   * is answered as one, never followed: it is somebody's, and the caller leaves it. An unreadable or unparseable file is
   * refused, because an apply that merged without it would replace what the person has.
   */
  private async readExistingSettings(
    backup: string,
    format: SettingsFormat,
  ): Promise<
    | { readonly kind: 'link' }
    | { readonly kind: 'oversized' }
    | { readonly kind: 'settings'; readonly settings: SettingsObject; readonly text: string }
    | undefined
  > {
    const stats = await this.disk.lstat(backup);
    // Absent is the ordinary first-apply case and carries nothing to preserve.
    if (stats === undefined) return undefined;
    if (stats.kind === 'symlink') return { kind: 'link' };
    if (stats.kind !== 'file') {
      throw new Error(`refusing to merge settings over ${backup}: it is not a regular file`);
    }
    let document: string;
    try {
      const bytes = await this.disk.readBytes(backup, MAX_READ_BYTES + 1);
      if (bytes.length > MAX_READ_BYTES) return { kind: 'oversized' };
      document = new TextDecoder().decode(bytes);
    } catch (error) {
      throw new Error(`refusing to merge settings over ${backup}: it could not be read (${reasonOf(error)})`);
    }
    try {
      return { kind: 'settings', settings: parseSettings(document, format), text: document };
    } catch (error) {
      throw new Error(`refusing to merge settings over ${backup}: it could not be parsed (${reasonOf(error)})`);
    }
  }

  /**
   * A manifest on disk that is not one is derived data this apply writes again, so it never refuses the apply. Before it
   * is replaced the damaged bytes are kept ONCE, in ONE fixed aside file beside it (a self-describing envelope, owner-only),
   * so a person can still look at what the last version wrote. A copy rather than a move: the original stays in place until
   * the apply's own journal replaces it, so no reader sees the gap and a rolled-back apply leaves it exactly as it was.
   * Nothing is ever deleted or replaced: the aside is created once, when the name is free. Anything already at the name
   * (whoever made it, our own earlier aside included) is left exactly as it is. Best-effort: a copy that cannot be kept is
   * said once, naming the aside, and the manifest is still rebuilt.
   */
  private async keepUnreadableManifest(manifestPath: string): Promise<void> {
    const entry = await this.disk.lstat(manifestPath);
    if (entry?.kind !== 'file') return;
    let bytes: Uint8Array | undefined;
    try {
      // A read stops at its limit without saying so: one byte more than the bound tells a file that is too big (not kept,
      // and never a truncated copy of it) from one that just fits.
      bytes = await this.disk.readBytes(manifestPath, MAX_KEPT_DAMAGE_BYTES + 1);
      if (bytes.length > MAX_KEPT_DAMAGE_BYTES) bytes = undefined;
    } catch {
      bytes = undefined;
    }
    if (bytes !== undefined && readManifestText(new TextDecoder().decode(bytes)).kind !== 'unreadable') return;
    const aside = keptAsideName(manifestPath);
    const kept = bytes !== undefined && (await this.keepAside(aside, bytes));
    this.say?.(manifestRebuiltSentence(manifestPath, aside, kept));
  }

  /**
   * Whether `damaged` is now kept at `target`. Written through the one
   * root writer (a private temporary, then an exclusive link onto the name): ONLY when the name is free. A name that is
   * taken, by anything, is left untouched and nothing is written, so no publish or rename ever reaches an existing
   * entry. No call here removes anything.
   */
  private async keepAside(target: string, damaged: Uint8Array): Promise<boolean> {
    try {
      if ((await this.disk.lstat(target)) !== undefined) return false;
      await this.disk.create(target, Buffer.from(keptAsideText(damaged, sha256(damaged), this.now())), 0o600);
      return true;
    } catch {
      return false;
    }
  }

  private async writeManifest(plan: FleetApplyPlan, journal: MutationJournal): Promise<void> {
    await this.assertWritablePath(plan.manifestPath);
    const content = `${JSON.stringify(plan.manifest, null, 2)}\n`;
    await journal.captureDirectory(path.dirname(plan.manifestPath));
    await journal.capture(plan.manifestPath);
    await this.writeFileAtomically(plan.manifestPath, content, 0o600);
  }

  /**
   * Creates `destination` with `content`: the folder made first (each missing folder with the default folder mode), the
   * file created exclusively by the root (a private temporary linked into place), so a name that appeared since the
   * capture is refused rather than replaced.
   */
  private async writeFileAtomically(destination: string, content: string, mode: number): Promise<void> {
    await this.disk.makeFolder(path.dirname(destination), DEFAULT_FOLDER_MODE);
    try {
      await this.disk.create(destination, Buffer.from(content), mode);
    } catch (error) {
      if (error instanceof AlreadyExistsError) {
        throw new Error(`refusing to publish ${destination}: something arrived at the name after it was cleared`);
      }
      throw error;
    }
  }

  /**
   * Move a staged entry into its final name, refusing rather than overwriting.
   *
   * Every destination is captured before this runs, so the name is free and the move succeeds. If it does not,
   * something arrived in the window between the capture and the publish — and the root refuses a taken name rather than
   * replacing it. A directory moves whole.
   */
  private async publish(staged: string, destination: string): Promise<void> {
    const information = await this.disk.lstat(staged);
    // The copy makes regular files and folders only: anything else at the staged name was put there since, by whoever
    // can write the account's folder, and is not published under the account's name.
    if (information?.kind !== 'file' && information?.kind !== 'directory') {
      throw new Error(`refusing to publish ${destination}: the staged entry is not a regular file or a folder`);
    }
    try {
      await this.disk.rename(staged, destination);
    } catch (error) {
      if ((await this.disk.lstat(destination)) !== undefined) {
        throw new Error(`refusing to publish ${destination}: something arrived at the name after it was cleared`, {
          cause: error,
        });
      }
      throw error;
    }
  }
}
