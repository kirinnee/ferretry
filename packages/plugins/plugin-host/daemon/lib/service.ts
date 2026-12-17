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
import { type AddedManifest, checkAddedManifest } from './manifest.ts';
import { readManifest } from './manifest-source.ts';
import { pluginYaml } from './plugin-yaml.ts';
import type { ApprovalRecord, ApprovedCopies, ClientBundler, ListSigner, OwnerAsks, SourceFolders } from './ports.ts';
import { matchRoute } from './route-match.ts';
import { type ProxyRequest, type ProxyResponse } from './running.ts';
import { reviewAsk, type ReviewFacts } from './review.ts';
import { sourceProblem } from './source-checks.ts';
import { starterFiles, type StarterShape } from './starter.ts';
import type { RuntimeStatus, Supervisor } from './supervisor.ts';

/** The plugin supervisor as the service uses it. */
type PluginProcesses = Pick<Supervisor, 'activate' | 'stop' | 'stopAll' | 'status' | 'logs' | 'request'>;

export interface PluginHostDeps {
  readonly folders: SourceFolders;
  readonly copies: ApprovedCopies;
  readonly approvals: ApprovalRecord;
  readonly bundler: ClientBundler;
  readonly asks: OwnerAsks;
  readonly processes: PluginProcesses;
  readonly sha256: Sha256;
  readonly signer: ListSigner;
  readonly daemonId: () => string;
  readonly now: () => Instant;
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
  readonly client?: { readonly hash: string; readonly bytes: Uint8Array };
}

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

  constructor(deps: PluginHostDeps) {
    this.#deps = deps;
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
  #checked(
    id: string,
    files: FileSet,
    hasApproved: boolean,
  ): { readonly manifest?: AddedManifest; readonly refusal?: string; readonly unreadable?: true } {
    const source = files.get('manifest.ts');
    if (source === undefined) return { refusal: 'manifest.ts is missing: every plugin starts from one' };
    // Everything the owner is asked to approve must be readable as what it is: see `source-checks.ts`.
    const problem = sourceProblem(files);
    // `unreadable`: the folder is not shown as a diff either (it may be too long to make one, or hold bytes no diff can show).
    if (problem !== undefined) return { refusal: problem, unreadable: true };
    const read = readManifest(decoder.decode(source));
    if (!read.ok) return { refusal: `manifest.ts could not be read as data: ${read.error}` };
    const verdict = checkAddedManifest(read.manifest, {
      folderId: id,
      inTreeIds: new Set(this.#deps.inTree().map(plugin => plugin.id)),
      reservedSegments: this.#reservedSegments(),
      hasApprovedVersion: hasApproved,
    });
    return verdict.ok ? { manifest: verdict.manifest } : { refusal: verdict.problems.join('; ') };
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
    const checked: { readonly manifest?: AddedManifest; readonly refusal?: string; readonly unreadable?: true } =
      read.ok ? this.#checked(id, read.files, approvedHash !== undefined) : { refusal: read.reason };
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
      stat: changes.stat,
      diff: changes.text,
      replaces: entry.running?.version ?? entry.approved?.version,
      refusal: checked.refusal,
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
    const checked = this.#checked(id, files, approved !== undefined);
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
      stat: [...changes.stat],
      diff: changes.text,
      ...(checked.refusal === undefined ? {} : { refusal: checked.refusal }),
    };
  }

  /**
   * THE OWNER'S YES for the exact hash they read. The folder is read again NOW and must still hash to it (a newer save
   * makes this refuse and the watcher ask again); the bytes that were hashed are the bytes copied and run, so nothing
   * can change between the check and the copy. Only a person reaches this (`caller: 'person'` on the route).
   */
  async approve(id: string, hash: string): Promise<AddedPluginView> {
    const { files, hash: now } = await this.#current(id);
    const entry = this.#entry(id);
    if (now !== hash)
      throw new PluginHostError(
        409,
        `${id} was saved again after you read it; read the new version and approve that`,
        PLUGIN_ERROR_CODES.stale,
      );
    if (entry.approved?.hash === hash)
      throw new PluginHostError(409, `${id} is already the approved version`, PLUGIN_ERROR_CODES.nothingPending);
    const checked = this.#checked(id, files, entry.approved !== undefined);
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
    // THE APPROVE SEAM: the bytes just hashed are the bytes copied above; the client half is built ONCE from that copy and
    // the result kept beside it; the daemon half runs from that copy and nowhere else. A restart serves these same bytes.
    await this.#bring(id, entry.approved, directory, undefined);
    await this.#pruneCopies(id);
    this.#changed();
    return await this.view(id);
  }

  /**
   * Makes a version the running one, or leaves the running one alone and says why. The order is the safety: the client half
   * is made first (a half that does not build stops the switch), then the daemon half starts BESIDE the old one and only its
   * `ready` switches it in; only after that is the running fact replaced and recorded. Until then the old process, its
   * copy (a crash restarts it from there), its manifest, its routes and its client hash are what the proxy, the list and
   * the row use, and the caller prunes nothing.
   *
   * THE RUN SEAM: the daemon half is started from the approved copy's own path, never from the editable folder, and its
   * client half comes from `#clientOf`, which only ever hands out bytes that belong to this copy.
   */
  async #bring(id: string, target: Approved, directory: FencedPath, keptClient: string | undefined): Promise<boolean> {
    const entry = this.#entry(id);
    target.problem = undefined;
    const kept = entry.running === undefined ? '' : `; version ${entry.running.version} keeps running`;
    let client: Running['client'];
    if (target.hasClient) {
      const made = await this.#clientOf(id, target.hash, directory, keptClient);
      if (!made.ok) {
        target.problem = `version ${target.version} was approved but its client half did not build: ${made.error}${kept}`;
        return false;
      }
      client = made.client;
    }
    if (target.hasDaemon) {
      await this.#deps.processes.activate({
        id,
        version: target.version,
        hash: target.hash,
        entry: `${directory}/daemon/index.ts`,
      });
      const status = this.#deps.processes.status(id);
      if (status.running?.hash !== target.hash) {
        target.problem = `version ${target.version} was approved but did not start: ${status.error ?? status.parked ?? 'it ended'}${kept}`;
        return false;
      }
    } else await this.#deps.processes.stop(id);
    entry.running = {
      version: target.version,
      hash: target.hash,
      manifest: target.manifest as AddedManifest,
      hasDaemon: target.hasDaemon,
      ...(client === undefined ? {} : { client }),
    };
    // Proven: remembered next to the approval, so a restart starts THIS version before it tries anything newer.
    await this.#deps.approvals.markRunning(id, {
      version: target.version,
      hash: target.hash,
      ...(client === undefined ? {} : { clientHash: client.hash }),
    });
    return true;
  }

  /**
   * THE SERVE SEAM: the client half of an approved copy, built once. With no recorded hash it is built now from the copy
   * (the bundler refuses a build that read anything outside it) and the bytes are kept beside the copy; with one (a restart),
   * the kept bytes are read back and served only if they hash to exactly what was recorded: there is no second build, so
   * nothing but the approved copy's own bytes can come out of a restart, and anything else is refused.
   */
  async #clientOf(
    id: string,
    hash: string,
    directory: FencedPath,
    recorded: string | undefined,
  ): Promise<
    | { readonly ok: true; readonly client: { readonly hash: string; readonly bytes: Uint8Array } }
    | { readonly ok: false; readonly error: string }
  > {
    if (recorded !== undefined) {
      const bytes = await this.#deps.copies.readBundle(id, hash);
      if (bytes === undefined || (await this.#hex(bytes)) !== recorded)
        return {
          ok: false,
          error: 'the file kept from the approved build no longer matches what was approved, so it is not served',
        };
      return { ok: true, client: { hash: recorded, bytes } };
    }
    const built = await this.#deps.bundler.build(directory);
    if (!built.ok) return { ok: false, error: built.error };
    await this.#deps.copies.writeBundle(id, hash, built.bytes);
    return { ok: true, client: { hash: await this.#hex(built.bytes), bytes: built.bytes } };
  }

  /** Removes the copies nothing needs: only what is neither the owner's latest yes nor the proven running version stays. */
  async #pruneCopies(id: string): Promise<void> {
    const entry = this.#entry(id);
    const keep = [entry.approved?.hash, entry.running?.hash].filter((hash): hash is string => hash !== undefined);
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
  async remove(id: string): Promise<void> {
    const entry = this.#entries.get(id);
    const known = entry?.approved !== undefined || (await this.#deps.folders.mark(id)) !== undefined;
    if (!known) throw new PluginHostError(404, `there is no plugin ${id}`, PLUGIN_ERROR_CODES.notFound);
    await this.#deps.processes.stop(id);
    await this.#closeAsk(entry?.pending?.ask, 'source-gone', 'the plugin was removed');
    await this.#deps.approvals.delete(id);
    await this.#deps.copies.prune(id);
    await this.#deps.folders.remove(id);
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
    const checked = this.#checked(id, files, false);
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
   * starts first, from its own copy and its own kept client file, and (2) the owner's latest yes, when it is a different
   * version, is tried as an ordinary reload beside it. So a version that was approved but never started cannot take the place
   * of one that ran: a restart after a failed reload brings the old version back, and the failure shows on the row again.
   */
  async boot(): Promise<void> {
    const records = await this.#deps.approvals.all();
    for (const [id, record] of Object.entries(records)) {
      const entry = this.#entry(id);
      const proven = record.running;
      if (proven !== undefined && proven.hash !== record.hash) {
        const first = await this.#copyOf(id, proven.version, proven.hash, record.approvedAt);
        if (first.usable)
          await this.#bring(id, first.approved, this.#deps.copies.dir(id, proven.hash), proven.clientHash);
      }
      const next = await this.#copyOf(id, record.version, record.hash, record.approvedAt);
      entry.approved = next.approved;
      if (next.usable)
        await this.#bring(
          id,
          next.approved,
          this.#deps.copies.dir(id, record.hash),
          proven?.hash === record.hash ? proven.clientHash : undefined,
        );
      await this.#pruneCopies(id);
    }
    this.#changed();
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
    return await this.#deps.processes.request(
      id,
      text === undefined || text === '' ? request : { ...request, body: text },
    );
  }

  logs(id: string): readonly string[] {
    return this.#deps.processes.logs(id);
  }

  /** The client half this daemon serves: only the running version's, only at its own hash. */
  clientHalf(id: string, hash: string): Uint8Array | undefined {
    const client = this.#entries.get(id)?.running?.client;
    return client?.hash === hash ? client.bytes : undefined;
  }

  // ── views ────────────────────────────────────────────────────────────────────────────────────────────────────────

  #stateOf(
    entry: Entry | undefined,
    runtime: RuntimeStatus,
  ): { readonly state: PluginState; readonly reason?: string } {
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
      const { state, reason } = this.#stateOf(entry, runtime);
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
