import type { AskRef } from '@ferretry/core-asks/contract/v2';
import type { FencedPath, Log, PluginInventoryEntry } from '@ferretry/kernel/contract';
import { canonicalJson, type Instant } from '@ferretry/std';
import {
  type AddedPluginView,
  PLUGIN_ERROR_CODES,
  type PluginList,
  type PluginListEntry,
  type PluginReview,
  type PluginState,
  type PendingUpdate,
} from '../../contract/index.ts';
import { diffFolders } from './diff.ts';
import { contentHash, countedPaths, type FileSet, type Sha256, toHex } from './files.ts';
import { listEntries } from './list.ts';
import { LaunchGate } from './launch-gate.ts';
import { type AddedManifest, checkAddedManifest } from './manifest.ts';
import { readManifest } from './manifest-source.ts';
import { pluginYaml } from './plugin-yaml.ts';
import type {
  ApprovalRecord,
  ApprovedCopies,
  BuildOptions,
  BuiltHashes,
  Half,
  HalfBundler,
  ListSigner,
  OwnerAsks,
  SourceFolders,
} from './ports.ts';
import { matchRoute } from './route-match.ts';
import type { ProxyRequest, ProxyResponse } from './running.ts';
import { reviewAsk, type ReviewFacts } from './review.ts';
import { sourceAdvice, sourceProblem } from './source-checks.ts';
import { starterFiles, type StarterShape } from './starter.ts';
import type { RuntimeStatus, Supervisor } from './supervisor.ts';
import type { PluginHolds, PluginOrigins } from './registry/ports.ts';

/** The plugin supervisor as the service uses it. */
type PluginProcesses = Pick<Supervisor, 'activate' | 'stop' | 'stopAll' | 'status' | 'logs' | 'request'>;

export interface PluginHostDeps {
  readonly folders: SourceFolders;
  readonly copies: ApprovedCopies;
  readonly approvals: ApprovalRecord;
  readonly origins?: PluginOrigins;
  /** Plugins parked on purpose (a withdrawal, a blocked publisher). Without it the host cannot hold one. */
  readonly holds?: PluginHolds;
  readonly bundler: HalfBundler;
  readonly asks: OwnerAsks;
  readonly processes: PluginProcesses;
  readonly sha256: Sha256;
  readonly signer: ListSigner;
  readonly daemonId: () => string;
  readonly now: () => Instant;
  /** Gives the daemon’s main loop back for a turn: the source checks call it between slices of a large folder. */
  readonly pause: () => Promise<void>;
  /** The plugins built into this daemon, as the kernel lists them. */
  readonly inTree: () => readonly PluginInventoryEntry[];
  /** The first `/v1/` segments the kernel's own route table already starts routes with: never an added plugin's id. */
  readonly reserved: () => readonly string[];
  /** Told whenever the list changed. */
  readonly changed: () => void;
  readonly log: Log;
}

/** A refusal the route answers in the person's words. */
export class PluginHostError extends Error {
  override readonly name = 'PluginHostError';
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

interface Pending {
  readonly hash: string;
  readonly version?: string;
  readonly whatChanged?: string;
  readonly changedBy?: string;
  readonly ask?: string;
  readonly at: Instant;
  readonly refusal?: string;
}

/** What the owner said yes to: a decision, durable in the approval record. It need not be what is running. */
interface Approved {
  readonly version: string;
  readonly hash: string;
  readonly at: Instant;
  readonly manifest?: AddedManifest;
  readonly hasDaemon: boolean;
  readonly hasClient: boolean;
  /** Why this approved version is not (yet) the running one: shown on the row. */
  problem?: string;
}

/**
 * WHAT IS RUNNING: the version whose daemon half serves and whose client half the list names. It is committed only after
 * that version has been proven (its process said `ready`, its client half built), so a reload that fails leaves the
 * previous running version, its manifest, its routes and its client hash exactly as they were.
 */
interface Running {
  readonly version: string;
  readonly hash: string;
  readonly manifest: AddedManifest;
  readonly hasDaemon: boolean;
  /** The SHA-256 of the built daemon file this version runs on. */
  readonly daemonHash?: string;
  /** The built client file this version serves, and its SHA-256. */
  readonly client?: { readonly hash: string; readonly bytes: Uint8Array };
}

/** What `#checked` knows of a folder’s files. */
interface Checked {
  readonly manifest?: AddedManifest;
  readonly refusal?: string;
  readonly unreadable?: true;
  /** What is worth a look on the review screen: patterns, never a gate. */
  readonly advice: readonly string[];
}

/** How a version’s halves are made ready: built now from the copy, or read back from what the approval built and recorded. */
type Readiness = { readonly kind: 'build' } | { readonly kind: 'recorded'; readonly hashes: BuiltHashes };

/** One half made ready: the SHA-256 and the bytes of its built file. */
type HalfResult =
  | { readonly ok: true; readonly hash: string; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: string };

interface Entry {
  mark?: string;
  pending?: Pending;
  /** The latest decision of the owner's yes. */
  approved?: Approved;
  /** What serves right now. */
  running?: Running;
  /** The latest manifest read from the folder, for the row's title and hook points before a first yes. */
  shown?: AddedManifest;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/**
 * PLUGIN HOST (docs/code-plugins.md). Added plugins live in a folder an owner or a ferret edits; what RUNS is only ever a
 * copy the owner approved, stored by the hash of its files. A save makes ONE standing agenda ask with what changed and the
 * full diff; the owner's approval is an act of their own (a person's route behind the configure step-up) that names the hash
 * they read, so a newer save makes it refuse and ask again. Nothing in a folder is run, evaluated or served before that:
 * its manifest is read as data, and its client half is built from the approved copy in a sealed child.
 */
export class PluginHost {
  readonly #deps: PluginHostDeps;
  readonly #entries = new Map<string, Entry>();
  /** The ferret that last wrote a folder through this plugin's own routes (a save made by hand has no known writer). */
  readonly #writers = new Map<string, string>();
  /** The hashes the owner said no to, per plugin: read from the approval record, which is where they are kept. */
  #rejected: Readonly<Record<string, readonly string[]>> = {};
  #scanning: Promise<void> | undefined;
  readonly #mutations = new Map<string, Promise<void>>();
  /** Plugins parked on purpose, with the sentence the owner reads. Read from the hold record at boot. */
  #held = new Map<string, string>();

  constructor(deps: PluginHostDeps) {
    this.#deps = deps;
  }

  /** Approval, registry adoption and removal of the same plugin cannot overlap. */
  async mutate<T>(id: string, action: () => Promise<T>): Promise<T> {
    const prior = this.#mutations.get(id);
    let release!: () => void;
    const turn = new Promise<void>(resolve => {
      release = resolve;
    });
    this.#mutations.set(id, turn);
    await prior;
    try {
      return await action();
    } finally {
      release();
      if (this.#mutations.get(id) === turn) this.#mutations.delete(id);
    }
  }

  #entry(id: string): Entry {
    let entry = this.#entries.get(id);
    if (entry === undefined) {
      entry = {};
      this.#entries.set(id, entry);
    }
    return entry;
  }

  #changed(): void {
    this.#deps.changed();
  }

  /** The ferret that created or last wrote this folder through Plugin Host, when one did. */
  noteWriter(id: string, ferret: string | undefined): void {
    if (ferret === undefined) this.#writers.delete(id);
    else this.#writers.set(id, ferret);
  }

  async #hex(bytes: Uint8Array): Promise<string> {
    return toHex(await this.#deps.sha256(bytes));
  }

  #reservedCache: ReadonlySet<string> | undefined;

  /** The route table is fixed once the daemon is up, so its first segments are read once. */
  #reservedSegments(): ReadonlySet<string> {
    this.#reservedCache ??= new Set(this.#deps.reserved());
    return this.#reservedCache;
  }

  /** Reads and checks `manifest.ts` of a set of files. */
  async #checked(id: string, files: FileSet, hasApproved: boolean): Promise<Checked> {
    const source = files.get('manifest.ts');
    if (source === undefined) return { refusal: 'manifest.ts is missing: every plugin starts from one', advice: [] };
    // What the owner is asked to approve must be readable as what it is: see `source-checks.ts`. That is a fact about
    // reading, not the barrier: the barrier is the built files (`#bring`).
    const problem = await sourceProblem(files, this.#deps.pause);
    // `unreadable`: the folder is not shown as a diff either (it may be too long to make one, or hold bytes no diff can show).
    if (problem !== undefined) return { refusal: problem, unreadable: true, advice: [] };
    const advice = await sourceAdvice(files, this.#deps.pause);
    const read = readManifest(decoder.decode(source));
    if (!read.ok) return { refusal: `manifest.ts could not be read as data: ${read.error}`, advice };
    const verdict = checkAddedManifest(read.manifest, {
      folderId: id,
      inTreeIds: new Set(this.#deps.inTree().map(plugin => plugin.id)),
      reservedSegments: this.#reservedSegments(),
      hasApprovedVersion: hasApproved,
    });
    return verdict.ok ? { manifest: verdict.manifest, advice } : { refusal: verdict.problems.join('; '), advice };
  }

  // ── the watcher ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** One pass over every folder: new saves raise their ask, reverted ones drop it. Passes never overlap. */
  scan(): Promise<void> {
    this.#scanning ??= this.#scanOnce().finally(() => {
      this.#scanning = undefined;
    });
    return this.#scanning;
  }

  async #scanOnce(): Promise<void> {
    const approved = await this.#deps.approvals.all();
    this.#rejected = await this.#deps.approvals.rejected();
    const names = (await this.#deps.folders.ids()).filter(name => ID_PATTERN.test(name));
    for (const id of names) {
      try {
        await this.#scanFolder(id, approved[id]?.hash);
      } catch (error) {
        this.#deps.log.warn('plugin folder scan failed', {
          plugin: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  async #scanFolder(id: string, approvedHash: string | undefined): Promise<void> {
    const entry = this.#entry(id);
    const mark = await this.#deps.folders.mark(id);
    if (mark === undefined || mark === entry.mark) return;
    const read = await this.#deps.folders.read(id);
    if (read === undefined) return;
    const hash = read.ok
      ? await contentHash(read.files, this.#deps.sha256)
      : await this.#hex(encoder.encode(`unreadable\0${mark}`));
    if (hash === approvedHash) {
      entry.mark = mark;
      await this.#settle(id, entry);
      return;
    }
    if (entry.pending?.hash === hash || this.#rejected[id]?.includes(hash) === true) {
      entry.mark = mark;
      return;
    }
    const before = approvedHash === undefined ? undefined : await this.#deps.copies.read(id, approvedHash);
    const checked: Checked = read.ok
      ? await this.#checked(id, read.files, approvedHash !== undefined)
      : { refusal: read.reason, advice: [] };
    entry.shown = checked.manifest ?? entry.shown;
    const changedBy = this.#writers.get(id);
    const changes = read.ok && checked.unreadable !== true ? diffFolders(before, read.files) : { stat: [], text: '' };
    const facts: ReviewFacts = {
      id,
      version: checked.manifest?.version,
      author: checked.manifest?.author,
      changedBy,
      whatChanged: checked.manifest?.whatChanged,
      hookPoints: checked.manifest?.hookPoints ?? [],
      programs: checked.manifest?.programs ?? [],
      osLimits: checked.manifest?.osLimits ?? false,
      loadsCodeAtRunTime: checked.manifest?.loadsCodeAtRunTime ?? false,
      stat: changes.stat,
      diff: changes.text,
      replaces: entry.running?.version ?? entry.approved?.version,
      refusal: checked.refusal,
      advice: checked.advice,
    };
    // A newer save REPLACES the wording of the ask that is open (a standing raise), so there is never more than one.
    const ref = await this.#deps.asks.raise(reviewAsk(facts), {
      requestId: `plugin-host:${id}:${hash.slice(0, 24)}`,
      raiseKey: `plugin-host:${id}`,
      mode: 'standing',
    });
    entry.pending = {
      hash,
      ...(checked.manifest === undefined ? {} : { version: checked.manifest.version }),
      ...(checked.manifest?.whatChanged === undefined ? {} : { whatChanged: checked.manifest.whatChanged }),
      ...(changedBy === undefined ? {} : { changedBy }),
      ask: ref,
      at: this.#deps.now(),
      ...(checked.refusal === undefined ? {} : { refusal: checked.refusal }),
    };
    // The folder counts as seen only once the owner HAS been asked: a raise that fails is made again on the next pass.
    entry.mark = mark;
    this.#changed();
  }

  /** The folder is back to exactly what was approved: whatever waited is withdrawn, and the plugin is made sure to run. */
  async #settle(id: string, entry: Entry): Promise<void> {
    if (entry.pending !== undefined) {
      await this.#closeAsk(entry.pending.ask, 'withdrawn', 'the folder is back to the approved version');
      entry.pending = undefined;
      this.#changed();
    }
    await this.#forgetRejected(id);
  }

  async #forgetRejected(id: string): Promise<void> {
    if (this.#rejected[id] === undefined) return;
    await this.#deps.approvals.forgetRejected(id);
    const { [id]: _forgotten, ...rest } = this.#rejected;
    this.#rejected = rest;
  }

  async #closeAsk(
    ask: string | undefined,
    reason: 'withdrawn' | 'dismissed' | 'source-gone',
    note: string,
  ): Promise<void> {
    if (ask === undefined) return;
    try {
      await this.#deps.asks.close(ask as AskRef, { reason, note }, { requestId: `plugin-host:close:${ask}:${reason}` });
    } catch (error) {
      this.#deps.log.warn('plugin ask could not be closed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ── the owner's decisions ────────────────────────────────────────────────────────────────────────────────────────

  async #current(id: string): Promise<{ readonly files: FileSet; readonly hash: string }> {
    const read = await this.#deps.folders.read(id);
    if (read === undefined)
      throw new PluginHostError(404, `there is no plugin folder ${id}`, PLUGIN_ERROR_CODES.notFound);
    if (!read.ok)
      throw new PluginHostError(409, `${id} cannot be reviewed: ${read.reason}`, PLUGIN_ERROR_CODES.nothingPending);
    return { files: read.files, hash: await contentHash(read.files, this.#deps.sha256) };
  }

  /** Everything the owner reads before the yes, for the version now in the folder. */
  async review(id: string): Promise<PluginReview> {
    const { files, hash } = await this.#current(id);
    const entry = this.#entry(id);
    const approved = entry.approved;
    if (approved?.hash === hash)
      throw new PluginHostError(
        409,
        `${id} has nothing waiting: the folder is the approved version`,
        PLUGIN_ERROR_CODES.nothingPending,
      );
    const checked = await this.#checked(id, files, approved !== undefined);
    const before = approved === undefined ? undefined : await this.#deps.copies.read(id, approved.hash);
    const changes = checked.unreadable === true ? { stat: [], text: '' } : diffFolders(before, files);
    return {
      id,
      hash,
      ...(checked.manifest === undefined ? {} : { version: checked.manifest.version, author: checked.manifest.author }),
      ...(this.#writers.get(id) === undefined ? {} : { changedBy: this.#writers.get(id) as string }),
      ...(checked.manifest?.whatChanged === undefined ? {} : { whatChanged: checked.manifest.whatChanged }),
      hookPoints: [...(checked.manifest?.hookPoints ?? [])],
      programs: [...(checked.manifest?.programs ?? [])],
      osLimits: checked.manifest?.osLimits ?? false,
      loadsCodeAtRunTime: checked.manifest?.loadsCodeAtRunTime ?? false,
      stat: [...changes.stat],
      diff: changes.text,
      advice: [...checked.advice],
      ...(checked.refusal === undefined ? {} : { refusal: checked.refusal }),
    };
  }

  /**
   * THE OWNER'S YES for the exact hash they read. The folder is read again NOW and must still hash to it (a newer save
   * makes this refuse and the watcher ask again); the bytes that were hashed are the bytes copied and run, so nothing
   * can change between the check and the copy. Only a person reaches this (`caller: 'person'` on the route).
   */
  async approve(id: string, hash: string): Promise<AddedPluginView> {
    return await this.mutate(id, async () => await this.#approve(id, hash));
  }

  async #approve(id: string, hash: string): Promise<AddedPluginView> {
    const { files, hash: now } = await this.#current(id);
    const entry = this.#entry(id);
    if (now !== hash)
      throw new PluginHostError(
        409,
        `${id} was saved again after you read it; read the new version and approve that`,
        PLUGIN_ERROR_CODES.stale,
      );
    // The same version can be approved again only to make it ready again: its approval stands but it is not running and says why
    // (a build that did not finish, a built file that no longer matches). The bytes are the ones already approved.
    if (entry.approved?.hash === hash && entry.approved.problem === undefined)
      throw new PluginHostError(409, `${id} is already the approved version`, PLUGIN_ERROR_CODES.nothingPending);
    const checked = await this.#checked(id, files, entry.approved !== undefined);
    if (checked.manifest === undefined)
      throw new PluginHostError(
        409,
        `${id} cannot be approved: ${checked.refusal ?? 'its manifest was refused'}`,
        PLUGIN_ERROR_CODES.nothingPending,
      );
    const manifest = checked.manifest;
    const directory = await this.#deps.copies.write(id, hash, files);
    const at = this.#deps.now();
    // The yes is the owner's and is recorded at once. It does NOT make this version the running one: that happens in
    // `#bring`, only once the version has proved itself, and the previous copy stays on disk until then.
    await this.#deps.approvals.set(id, { version: manifest.version, hash, approvedAt: at });
    entry.approved = {
      version: manifest.version,
      hash,
      at,
      manifest,
      hasDaemon: files.has('daemon/index.ts'),
      hasClient: files.has('app/index.ts'),
    };
    await this.#closeAsk(entry.pending?.ask, 'withdrawn', 'approved');
    entry.pending = undefined;
    await this.#forgetRejected(id);
    entry.shown = manifest;
    await this.#deps.folders.writeGenerated(id, 'plugin.yaml', pluginYaml(manifest, shapesOf(files)));
    // THE APPROVE SEAM: the bytes just hashed are the bytes copied above; each half is built ONCE from that copy and the built
    // file kept beside it, its hash recorded with the approval; the daemon half runs on its built file and nowhere else. A restart
    // reads those files back and checks them against the recorded hashes: it builds nothing.
    const ready = await this.#bring(id, entry.approved, directory, { kind: 'build' });
    if (ready) await this.#pruneCopies(id);
    this.#changed();
    return await this.view(id);
  }

  /**
   * Makes a version the running one, or leaves the running one alone and says why. THE BUILT FILES ARE THE BOUNDARY: each half
   * of the copy is made into one file (a build refuses any input outside the copy), or, at a restart, that file is read back
   * and must hash to exactly what the approval recorded. The built daemon file is what the process runs; the built client file
   * is what is served. The order is the safety: the halves are made first (a half that does not come ready stops the switch),
   * then the daemon half starts BESIDE the old one and only its `ready` switches it in; only after that is the running fact
   * replaced and recorded. Until then the old process, its copy and built files (a crash restarts it from there), its
   * manifest, its routes and its client hash are what the proxy, the list and the row use.
   */
  async #bring(id: string, target: Approved, directory: FencedPath, readiness: Readiness): Promise<boolean> {
    const entry = this.#entry(id);
    // A held plugin is never started, whatever was approved.
    if (this.#held.has(id)) return false;
    target.problem = undefined;
    const kept = entry.running === undefined ? '' : `; version ${entry.running.version} keeps running`;
    const made: { client?: Extract<HalfResult, { ok: true }>; daemon?: Extract<HalfResult, { ok: true }> } = {};
    for (const half of ['client', 'daemon'] as const) {
      if (!(half === 'client' ? target.hasClient : target.hasDaemon)) continue;
      const result = await this.#halfOf(id, target.hash, half, directory, readiness, {
        loadsCodeAtRunTime: target.manifest?.loadsCodeAtRunTime === true,
        startsPrograms: (target.manifest?.programs.length ?? 0) > 0,
      });
      if (!result.ok) {
        target.problem = `version ${target.version} was approved but its ${half} half ${readiness.kind === 'build' ? 'did not build' : 'could not be made ready'}: ${result.error}${kept}`;
        return false;
      }
      made[half] = result;
    }
    // Recorded with the approval the moment the build succeeded, so a restart serves THESE bytes, never a rebuild.
    if (readiness.kind === 'build' && (made.client !== undefined || made.daemon !== undefined))
      await this.#deps.approvals.markBuilt(id, target.hash, builtHashes(made.client?.hash, made.daemon?.hash));
    const running = {
      version: target.version,
      hash: target.hash,
      manifest: target.manifest as AddedManifest,
      hasDaemon: target.hasDaemon,
      ...(made.daemon === undefined ? {} : { daemonHash: made.daemon.hash }),
      ...(made.client === undefined ? {} : { client: { hash: made.client.hash, bytes: made.client.bytes } }),
    };
    if (target.hasDaemon) {
      const gate = new LaunchGate(this.#deps.approvals, this.#deps.copies, this.#deps.sha256, {
        id,
        version: target.version,
        hash: target.hash,
        daemonHash: (made.daemon as Extract<HalfResult, { ok: true }>).hash,
      });
      await this.#deps.processes.activate(
        {
          id,
          version: target.version,
          hash: target.hash,
          entry: this.#deps.copies.builtPath(id, target.hash, 'daemon'),
          cwd: directory,
          hooks: target.manifest?.daemonHooks,
          limits: target.manifest?.limits,
          load: async () => await gate.load(),
          approved: async () => await gate.approved(),
        },
        () => {
          entry.running = running;
          target.problem = undefined;
        },
      );
      const status = this.#deps.processes.status(id);
      if (status.running?.hash !== target.hash) {
        target.problem = `version ${target.version} was approved but did not start: ${status.error ?? status.parked ?? 'it ended'}${kept}`;
        return false;
      }
    } else await this.#deps.processes.stop(id);
    entry.running = running;
    // Proven: remembered next to the approval, so a restart starts THIS version before it tries anything newer.
    await this.#deps.approvals.markRunning(id, {
      version: target.version,
      hash: target.hash,
      ...builtHashes(made.client?.hash, made.daemon?.hash),
    });
    return true;
  }

  /**
   * THE BUILD AND SERVE SEAM for one half of an approved copy. Built (at the approval): the sealed child builds it, the bytes are
   * kept beside the copy and hashed. Recorded (a restart): the kept bytes are read back and used only if they hash to exactly
   * what the approval recorded; with nothing recorded the half was never built and is NOT built now (an approved version that
   * never came ready is made ready again by approving it again), and anything that does not match is refused.
   */
  async #halfOf(
    id: string,
    hash: string,
    half: Half,
    directory: FencedPath,
    readiness: Readiness,
    options: Required<BuildOptions>,
  ): Promise<HalfResult> {
    if (readiness.kind === 'build') {
      const built = await this.#deps.bundler.build(directory, half, options);
      if (!built.ok) return { ok: false, error: built.error };
      await this.#deps.copies.writeBuilt(id, hash, half, built.bytes);
      return { ok: true, hash: await this.#hex(built.bytes), bytes: built.bytes };
    }
    const recorded = half === 'client' ? readiness.hashes.clientHash : readiness.hashes.daemonHash;
    if (recorded === undefined)
      return {
        ok: false,
        error: 'it was approved but never built, so nothing is started or served; approve it again to build it',
      };
    const bytes = await this.#deps.copies.readBuilt(id, hash, half);
    if (bytes === undefined || (await this.#hex(bytes)) !== recorded)
      return {
        ok: false,
        error: 'the file kept from the approved build no longer matches what was approved, so it is not used',
      };
    return { ok: true, hash: recorded, bytes };
  }

  /**
   * Removes the copies nothing needs. What stays is read from the APPROVAL RECORD (the owner's latest yes and the version that
   * proved itself), never from what happens to be in memory: a boot where both starts failed must not delete the proven
   * version’s copy and built files while the record still says it runs. Called only after a version came ready.
   */
  async #pruneCopies(id: string): Promise<void> {
    const record = (await this.#deps.approvals.all())[id];
    const keep = [record?.hash, record?.running?.hash].filter((hash): hash is string => hash !== undefined);
    await this.#deps.copies.prune(id, [...new Set(keep)]);
  }

  /** The owner's no: the version they read is not loaded, now or later; a different save asks again. */
  async reject(id: string, hash: string): Promise<AddedPluginView> {
    const entry = this.#entry(id);
    if (entry.pending?.hash !== hash)
      throw new PluginHostError(409, `${id} has no waiting version with that hash`, PLUGIN_ERROR_CODES.stale);
    await this.#closeAsk(entry.pending.ask, 'dismissed', 'rejected');
    await this.#deps.approvals.reject(id, hash);
    this.#rejected = { ...this.#rejected, [id]: [...(this.#rejected[id] ?? []).filter(known => known !== hash), hash] };
    entry.pending = undefined;
    this.#changed();
    return await this.view(id);
  }

  /** `fy plugin rm`: stops it, forgets its approval and copies and deletes its folder. */
  async remove(id: string, captureSource?: () => Promise<boolean | void>): Promise<void> {
    await this.mutate(id, async () => await this.#remove(id, captureSource));
  }

  async #remove(id: string, captureSource?: () => Promise<boolean | void>): Promise<void> {
    const entry = this.#entries.get(id);
    const known = entry?.approved !== undefined || (await this.#deps.folders.mark(id)) !== undefined;
    // Registry removal captures and checks its folder before any runtime or approval awaits.
    if ((await captureSource?.()) === false) return;
    if (!known) throw new PluginHostError(404, `there is no plugin ${id}`, PLUGIN_ERROR_CODES.notFound);
    await this.#deps.processes.stop(id);
    await this.#closeAsk(entry?.pending?.ask, 'source-gone', 'the plugin was removed');
    await this.#deps.approvals.delete(id);
    await this.#deps.copies.prune(id);
    if (captureSource === undefined) await this.#deps.folders.remove(id);
    await this.#deps.origins?.delete(id);
    // A registry removal can still roll back, and a rolled-back plugin must not run: its hold is dropped by `discardHold`
    // once the registry has written the removal down.
    if (captureSource === undefined) await this.#dropHold(id);
    this.#entries.delete(id);
    this.#writers.delete(id);
    const { [id]: _forgotten, ...rest } = this.#rejected;
    this.#rejected = rest;
    this.#changed();
  }

  // ── starter folders ──────────────────────────────────────────────────────────────────────────────────────────────

  /** `fy plugin new`: writes a starter folder. Runs nothing. */
  async create(id: string, shape: StarterShape): Promise<readonly string[]> {
    if (!ID_PATTERN.test(id) || id.length > 40)
      throw new PluginHostError(400, 'a plugin id is kebab-case, at most 40 characters', PLUGIN_ERROR_CODES.badId);
    if (this.#reservedSegments().has(id))
      throw new PluginHostError(
        409,
        `the id "${id}" starts routes Ferretry itself serves; an added plugin cannot take it`,
        PLUGIN_ERROR_CODES.idTaken,
      );
    if (this.#deps.inTree().some(plugin => plugin.id === id))
      throw new PluginHostError(
        409,
        `the id "${id}" belongs to a plugin built into Ferretry`,
        PLUGIN_ERROR_CODES.idTaken,
      );
    const files = starterFiles(id, shape);
    if (!(await this.#deps.folders.create(id, files)))
      throw new PluginHostError(409, `there is already a plugin folder ${id}`, PLUGIN_ERROR_CODES.idTaken);
    this.#changed();
    return [...files.keys()].sort();
  }

  // ── what runs ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** A copy read back and proved to still hash to its name, as the version it was approved as; or why it cannot be used. */
  async #copyOf(
    id: string,
    version: string,
    hash: string,
    at: Instant,
  ): Promise<{ readonly approved: Approved; readonly usable: boolean }> {
    const files = await this.#deps.copies.read(id, hash);
    if (files === undefined || (await contentHash(files, this.#deps.sha256)) !== hash) {
      this.#deps.log.warn('approved plugin copy does not match its hash', { plugin: id });
      return {
        usable: false,
        approved: {
          version,
          hash,
          at,
          hasDaemon: false,
          hasClient: false,
          problem: 'its approved copy no longer matches what you approved, so it was not started',
        },
      };
    }
    const checked = await this.#checked(id, files, false);
    const approved: Approved = {
      version,
      hash,
      at,
      ...(checked.manifest === undefined ? {} : { manifest: checked.manifest }),
      hasDaemon: files.has('daemon/index.ts'),
      hasClient: files.has('app/index.ts'),
      ...(checked.manifest === undefined
        ? { problem: `its manifest was refused: ${checked.refusal ?? 'unknown'}` }
        : {}),
    };
    return { approved, usable: checked.manifest !== undefined };
  }

  /**
   * At boot, per plugin: every copy is proved to still hash to its name, then (1) the version that PROVED itself last time
   * starts first, from its own copy and its own kept built files (each checked against the hash the approval recorded), and (2) the owner's latest yes, when it is a different
   * version, is tried as an ordinary reload beside it. So a version that was approved but never started cannot take the place
   * of one that ran: a restart after a failed reload brings the old version back, and the failure shows on the row again.
   */
  async boot(only?: string): Promise<void> {
    this.#held = new Map(Object.entries((await this.#deps.holds?.all()) ?? {}));
    if (only === undefined) await this.#forgetOrphanHolds();
    const records = await this.#deps.approvals.all();
    for (const [id, record] of Object.entries(records)) {
      if (only !== undefined && id !== only) continue;
      const entry = this.#entry(id);
      try {
        const proven = record.running;
        let ready = false;
        if (proven !== undefined && proven.hash !== record.hash) {
          const first = await this.#copyOf(id, proven.version, proven.hash, record.approvedAt);
          if (first.usable)
            ready = await this.#bring(id, first.approved, this.#deps.copies.dir(id, proven.hash), {
              kind: 'recorded',
              hashes: builtHashes(proven.clientHash, proven.daemonHash),
            });
        }
        const next = await this.#copyOf(id, record.version, record.hash, record.approvedAt);
        entry.approved = next.approved;
        if (next.usable) {
          const same = proven?.hash === record.hash ? proven : record;
          const nextReady = await this.#bring(id, next.approved, this.#deps.copies.dir(id, record.hash), {
            kind: 'recorded',
            hashes: builtHashes(same.clientHash, same.daemonHash),
          });
          ready = ready || nextReady;
        }
        if (ready) await this.#pruneCopies(id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        entry.approved = {
          version: record.version,
          hash: record.hash,
          at: record.approvedAt,
          hasDaemon: false,
          hasClient: false,
          problem: `version ${record.version} could not be read or started: ${message}`,
        };
        this.#deps.log.warn('approved plugin failed at boot', { plugin: id });
      }
    }
    this.#changed();
  }

  /**
   * Parks a plugin on purpose, or releases it (`reason` undefined). A held plugin stops at once and is never started, at any
   * boot or approval, until it is released or removed; the reason is what its row says. The hold is durable.
   */
  async hold(id: string, reason: string | undefined): Promise<void> {
    const holds = this.#deps.holds;
    if (holds === undefined) throw new Error('this host cannot hold a plugin: it keeps no hold record');
    await this.mutate(id, async () => {
      if (reason === undefined) {
        if (!this.#held.has(id)) return;
        await holds.delete(id);
        this.#held.delete(id);
        await this.boot(id);
        return;
      }
      await holds.set(id, reason);
      this.#held.set(id, reason);
      await this.#deps.processes.stop(id);
      const entry = this.#entries.get(id);
      if (entry !== undefined) entry.running = undefined;
      this.#changed();
    });
  }

  /** Forgets a hold for good. The registry calls it once the removal of the plugin it parked has been written down. */
  async discardHold(id: string): Promise<void> {
    await this.mutate(id, async () => await this.#dropHold(id));
  }

  async #dropHold(id: string): Promise<void> {
    await this.#deps.holds?.delete(id);
    this.#held.delete(id);
  }

  /** A hold whose plugin has no approval and no folder is a leftover of a removal whose last step did not run. */
  async #forgetOrphanHolds(): Promise<void> {
    const approved = await this.#deps.approvals.all();
    for (const id of [...this.#held.keys()])
      if (approved[id] === undefined && (await this.#deps.folders.mark(id)) === undefined) await this.#dropHold(id);
  }

  /** Stops every plugin process (the daemon is stopping). */
  async stop(): Promise<void> {
    await this.#deps.processes.stopAll();
  }

  /**
   * Answers a call on `/v1/<id>/…` by the plugin that is RUNNING and whose running manifest declared that exact route;
   * `undefined` for anything else (an id that is not an added plugin, a route nobody declared, a version that is only
   * approved). The body is read only after that, so a call that will be 404 never makes the daemon read it.
   */
  async proxy(
    id: string,
    request: ProxyRequest,
    body: () => Promise<string | undefined> = async () => undefined,
  ): Promise<ProxyResponse | undefined> {
    // An id the kernel's own routes start with is never a plugin's, whatever a folder with that name declares.
    if (this.#reservedSegments().has(id)) return undefined;
    const running = this.#entries.get(id)?.running;
    if (running === undefined || !running.hasDaemon) return undefined;
    if (matchRoute(running.manifest.routes, request.method, request.path) === undefined) return undefined;
    const text = await body();
    if (this.#entries.get(id)?.running !== running) return undefined;
    return await this.#deps.processes.request(
      id,
      text === undefined || text === '' ? request : { ...request, body: text },
      running.hash,
    );
  }

  logs(id: string): readonly string[] {
    return this.#deps.processes.logs(id);
  }

  /** The client half this daemon serves: only the running version's, only at its own hash. */
  clientHalf(id: string, hash: string): Uint8Array | undefined {
    if (this.#held.has(id)) return undefined;
    const client = this.#entries.get(id)?.running?.client;
    return client?.hash === hash ? client.bytes : undefined;
  }

  // ── views ────────────────────────────────────────────────────────────────────────────────────────────────────────

  #stateOf(
    id: string | undefined,
    entry: Entry | undefined,
    runtime: RuntimeStatus,
  ): { readonly state: PluginState; readonly reason?: string } {
    const held = id === undefined ? undefined : this.#held.get(id);
    if (held !== undefined) return { state: 'parked', reason: held };
    if (runtime.parked !== undefined) return { state: 'parked', reason: runtime.parked };
    const approved = entry?.approved;
    if (approved === undefined) {
      return entry?.pending === undefined
        ? { state: 'stopped', reason: 'not approved' }
        : { state: 'pending-approval', reason: entry.pending.refusal ?? 'waiting for your yes' };
    }
    const running = entry?.running;
    // Nothing has been proven yet: the approved version has not started (or its copy was refused at boot).
    if (running === undefined) return { state: 'stopped', reason: approved.problem ?? runtime.error ?? 'not running' };
    if (running.hasDaemon && runtime.running === undefined)
      return { state: 'stopped', reason: runtime.error ?? 'not running' };
    // A running version, and maybe a newer approved one that failed or a newer save that waits: both say so on the row.
    const reason =
      approved.problem ?? (entry?.pending === undefined ? undefined : 'a newer version is waiting for your yes');
    return { state: 'running', ...(reason === undefined ? {} : { reason }) };
  }

  async #ids(): Promise<readonly string[]> {
    const folders = (await this.#deps.folders.ids()).filter(name => ID_PATTERN.test(name));
    return [...new Set([...folders, ...Object.keys(await this.#deps.approvals.all())])].sort();
  }

  async view(id: string): Promise<AddedPluginView> {
    const views = await this.views();
    const view = views.find(candidate => candidate.id === id);
    if (view === undefined) throw new PluginHostError(404, `there is no plugin ${id}`, PLUGIN_ERROR_CODES.notFound);
    return view;
  }

  async views(): Promise<readonly AddedPluginView[]> {
    const ids = await this.#ids();
    return ids.map(id => {
      const entry = this.#entries.get(id);
      const runtime = this.#deps.processes.status(id);
      const { state, reason } = this.#stateOf(id, entry, runtime);
      const manifest = entry?.running?.manifest ?? entry?.approved?.manifest ?? entry?.shown;
      const pending: PendingUpdate | undefined = entry?.pending;
      return {
        id,
        ...(manifest === undefined
          ? {}
          : { title: manifest.title, author: manifest.author, describe: manifest.describe }),
        shapes: shapesOfEntry(entry),
        state,
        ...(reason === undefined ? {} : { reason }),
        ...(entry?.approved === undefined
          ? {}
          : { approved: { version: entry.approved.version, hash: entry.approved.hash, at: entry.approved.at } }),
        ...(pending === undefined ? {} : { pending }),
        ...(runtime.error === undefined ? {} : { error: runtime.error }),
        osLimits: manifest?.osLimits ?? false,
        loadsCodeAtRunTime: manifest?.loadsCodeAtRunTime ?? false,
        programs: [...(manifest?.programs ?? [])],
        hookPoints: [...(manifest?.hookPoints ?? [])],
        crashes: runtime.crashes,
      };
    });
  }

  /** `GET /v1/plugins/list`: every plugin, in-tree and added, signed by this daemon's identity. */
  async list(): Promise<PluginList> {
    const views = await this.views();
    const added = views.map(view => {
      const entry = this.#entries.get(view.id);
      return {
        id: view.id,
        version: entry?.running?.version ?? view.approved?.version ?? view.pending?.version ?? '0.0.0',
        state: view.state,
        reason: view.reason,
        clientHash: entry?.running?.client?.hash,
      };
    });
    const entries: readonly PluginListEntry[] = listEntries(this.#deps.inTree(), added);
    const document = { daemonId: this.#deps.daemonId(), signedAt: this.#deps.now(), entries };
    const canonical = canonicalJson(document);
    if (!canonical.ok) throw new Error(`the plugin list could not be written canonically: ${canonical.reason}`);
    const signed = await this.#deps.signer.sign(encoder.encode(canonical.text));
    return { ...document, entries: [...entries], publicKey: signed.publicKey, signature: signed.signature };
  }
}

/** The hashes of the built files, with only the halves that have one. */
function builtHashes(clientHash: string | undefined, daemonHash: string | undefined): BuiltHashes {
  return {
    ...(clientHash === undefined ? {} : { clientHash }),
    ...(daemonHash === undefined ? {} : { daemonHash }),
  };
}

/** Which halves a folder's files make. */
export function shapesOf(files: FileSet): ('daemon' | 'client')[] {
  const paths = countedPaths(files);
  return [
    ...(paths.some(path => path.startsWith('daemon/')) ? (['daemon'] as const) : []),
    ...(paths.some(path => path.startsWith('app/')) ? (['client'] as const) : []),
  ];
}

function shapesOfEntry(entry: Entry | undefined): ('daemon' | 'client')[] {
  return [
    ...(entry?.running?.hasDaemon === true ? (['daemon'] as const) : []),
    ...(entry?.running?.client !== undefined ? (['client'] as const) : []),
  ];
}
