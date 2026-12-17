import type { AskRef } from '@ferretry/core-asks/contract/v2';
import type { Log, PluginInventoryEntry } from '@ferretry/kernel/contract';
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
import { renderChanges, changeStat } from './diff.ts';
import { contentHash, countedPaths, type FileSet, type Sha256, toHex } from './files.ts';
import { listEntries } from './list.ts';
import { type AddedManifest, checkAddedManifest } from './manifest.ts';
import { pluginYaml } from './plugin-yaml.ts';
import type {
  ApprovalRecord,
  ApprovedCopies,
  ClientBundler,
  ListSigner,
  ManifestEvaluator,
  OwnerAsks,
  SourceFolders,
} from './ports.ts';
import { matchRoute } from './route-match.ts';
import { type ProxyRequest, type ProxyResponse } from './running.ts';
import { reviewAsk, type ReviewFacts } from './review.ts';
import { starterFiles, type StarterShape } from './starter.ts';
import type { RuntimeStatus, Supervisor } from './supervisor.ts';

/** The plugin supervisor as the service uses it. */
type PluginProcesses = Pick<Supervisor, 'activate' | 'stop' | 'stopAll' | 'status' | 'logs' | 'request'>;

export interface PluginHostDeps {
  readonly folders: SourceFolders;
  readonly copies: ApprovedCopies;
  readonly approvals: ApprovalRecord;
  readonly evaluator: ManifestEvaluator;
  readonly bundler: ClientBundler;
  readonly asks: OwnerAsks;
  readonly processes: PluginProcesses;
  readonly sha256: Sha256;
  readonly signer: ListSigner;
  readonly daemonId: () => string;
  readonly now: () => Instant;
  /** The plugins built into this daemon, as the kernel lists them. */
  readonly inTree: () => readonly PluginInventoryEntry[];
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

interface Approved {
  readonly version: string;
  readonly hash: string;
  readonly at: Instant;
  readonly manifest?: AddedManifest;
  readonly hasDaemon: boolean;
  readonly hasClient: boolean;
  /** The client half's built bytes and their hash, while this version is the approved one. */
  client?: { readonly hash: string; readonly bytes: Uint8Array };
  /** Why the approved copy could not be started or built (shown on the row). */
  problem?: string;
}

interface Entry {
  mark?: string;
  pending?: Pending;
  rejected?: string;
  approved?: Approved;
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
 * they read, so a newer save makes it refuse and ask again. Nothing in a folder is run, evaluated outside a sealed context
 * or served before that.
 */
export class PluginHost {
  readonly #deps: PluginHostDeps;
  readonly #entries = new Map<string, Entry>();
  /** The ferret that last wrote a folder through this plugin's own routes (a save made by hand has no known writer). */
  readonly #writers = new Map<string, string>();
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

  /** Reads and checks `manifest.ts` of a set of files. */
  async #checked(
    id: string,
    files: FileSet,
    hasApproved: boolean,
  ): Promise<{ readonly manifest?: AddedManifest; readonly refusal?: string }> {
    const source = files.get('manifest.ts');
    if (source === undefined) return { refusal: 'manifest.ts is missing: every plugin starts from one' };
    const evaluated = await this.#deps.evaluator.evaluate(decoder.decode(source));
    if (!evaluated.ok) return { refusal: `manifest.ts could not be read as data: ${evaluated.error}` };
    const verdict = checkAddedManifest(evaluated.manifest, {
      folderId: id,
      inTreeIds: new Set(this.#deps.inTree().map(plugin => plugin.id)),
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
    entry.mark = mark;
    const hash = read.ok
      ? await contentHash(read.files, this.#deps.sha256)
      : await this.#hex(encoder.encode(`unreadable\0${mark}`));
    if (hash === approvedHash) {
      await this.#settle(entry);
      return;
    }
    if (entry.pending?.hash === hash || entry.rejected === hash) return;
    const before = approvedHash === undefined ? undefined : await this.#deps.copies.read(id, approvedHash);
    const checked = read.ok
      ? await this.#checked(id, read.files, approvedHash !== undefined)
      : { refusal: read.reason };
    entry.shown = checked.manifest ?? entry.shown;
    const changedBy = this.#writers.get(id);
    const facts: ReviewFacts = {
      id,
      version: checked.manifest?.version,
      author: checked.manifest?.author,
      changedBy,
      whatChanged: checked.manifest?.whatChanged,
      hookPoints: checked.manifest?.hookPoints ?? [],
      programs: checked.manifest?.programs ?? [],
      osLimits: checked.manifest?.osLimits ?? false,
      stat: read.ok ? changeStat(before, read.files) : [],
      diff: read.ok ? renderChanges(before, read.files) : '',
      replaces: entry.approved?.version,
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
    this.#changed();
  }

  /** The folder is back to exactly what was approved: whatever waited is withdrawn, and the plugin is made sure to run. */
  async #settle(entry: Entry): Promise<void> {
    if (entry.pending !== undefined) {
      await this.#closeAsk(entry.pending.ask, 'withdrawn', 'the folder is back to the approved version');
      entry.pending = undefined;
      this.#changed();
    }
    entry.rejected = undefined;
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
    return {
      id,
      hash,
      ...(checked.manifest === undefined ? {} : { version: checked.manifest.version, author: checked.manifest.author }),
      ...(this.#writers.get(id) === undefined ? {} : { changedBy: this.#writers.get(id) as string }),
      ...(checked.manifest?.whatChanged === undefined ? {} : { whatChanged: checked.manifest.whatChanged }),
      hookPoints: [...(checked.manifest?.hookPoints ?? [])],
      programs: [...(checked.manifest?.programs ?? [])],
      osLimits: checked.manifest?.osLimits ?? false,
      stat: [...changeStat(before, files)],
      diff: renderChanges(before, files),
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
    await this.#deps.approvals.set(id, { version: manifest.version, hash, approvedAt: at });
    const previous = entry.approved?.hash;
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
    entry.rejected = undefined;
    entry.shown = manifest;
    await this.#deps.folders.writeGenerated(id, 'plugin.yaml', pluginYaml(manifest, shapesOf(files)));
    await this.#bring(id, entry.approved, directory);
    if (previous !== undefined) await this.#deps.copies.prune(id, hash);
    this.#changed();
    return await this.view(id);
  }

  /** Starts the approved copy's halves: builds the client bundle and switches the daemon half to it. */
  async #bring(id: string, approved: Approved, directory: string): Promise<void> {
    approved.problem = undefined;
    approved.client = undefined;
    if (approved.hasDaemon) {
      // The switch happens here, beside the old version, and a failed start keeps the old one running (the supervisor says why).
      await this.#deps.processes.activate({
        id,
        version: approved.version,
        hash: approved.hash,
        entry: `${directory}/daemon/index.ts`,
      });
    } else await this.#deps.processes.stop(id);
    if (!approved.hasClient) return;
    const built = await this.#deps.bundler.build(directory);
    if (built.ok) approved.client = { hash: await this.#hex(built.bytes), bytes: built.bytes };
    else approved.problem = `the client half did not build: ${built.error}`;
  }

  /** The owner's no: the version they read is not loaded, now or later; a different save asks again. */
  async reject(id: string, hash: string): Promise<AddedPluginView> {
    const entry = this.#entry(id);
    if (entry.pending?.hash !== hash)
      throw new PluginHostError(409, `${id} has no waiting version with that hash`, PLUGIN_ERROR_CODES.stale);
    await this.#closeAsk(entry.pending.ask, 'dismissed', 'rejected');
    entry.rejected = hash;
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
    this.#changed();
  }

  // ── starter folders ──────────────────────────────────────────────────────────────────────────────────────────────

  /** `fy plugin new`: writes a starter folder. Runs nothing. */
  async create(id: string, shape: StarterShape): Promise<readonly string[]> {
    if (!ID_PATTERN.test(id) || id.length > 40)
      throw new PluginHostError(400, 'a plugin id is kebab-case, at most 40 characters', PLUGIN_ERROR_CODES.badId);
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

  /** At boot: every approved copy is proved to still hash to its name, then started. A copy that does not is never run. */
  async boot(): Promise<void> {
    const approved = await this.#deps.approvals.all();
    for (const [id, record] of Object.entries(approved)) {
      const entry = this.#entry(id);
      const files = await this.#deps.copies.read(id, record.hash);
      if (files === undefined || (await contentHash(files, this.#deps.sha256)) !== record.hash) {
        entry.approved = {
          version: record.version,
          hash: record.hash,
          at: record.approvedAt,
          hasDaemon: false,
          hasClient: false,
          problem: 'its approved copy no longer matches what you approved, so it was not started',
        };
        this.#deps.log.warn('approved plugin copy does not match its hash', { plugin: id });
        continue;
      }
      const checked = await this.#checked(id, files, false);
      entry.approved = {
        version: record.version,
        hash: record.hash,
        at: record.approvedAt,
        ...(checked.manifest === undefined ? {} : { manifest: checked.manifest }),
        hasDaemon: files.has('daemon/index.ts'),
        hasClient: files.has('app/index.ts'),
      };
      if (checked.manifest === undefined)
        entry.approved.problem = `its manifest was refused: ${checked.refusal ?? 'unknown'}`;
      else await this.#bring(id, entry.approved, this.#deps.copies.dir(id, record.hash));
    }
    this.#changed();
  }

  /** Stops every plugin process (the daemon is stopping). */
  async stop(): Promise<void> {
    await this.#deps.processes.stopAll();
  }

  /** Answers a call on `/v1/<id>/…` by the approved plugin that declared it; `undefined` when no running plugin did. */
  async proxy(id: string, request: ProxyRequest): Promise<ProxyResponse | undefined> {
    const approved = this.#entries.get(id)?.approved;
    if (approved?.manifest === undefined || !approved.hasDaemon) return undefined;
    if (matchRoute(approved.manifest.routes, request.method, request.path) === undefined) return undefined;
    return await this.#deps.processes.request(id, request);
  }

  logs(id: string): readonly string[] {
    return this.#deps.processes.logs(id);
  }

  /** The client half this daemon serves: only the approved one, only at its own hash. */
  clientHalf(id: string, hash: string): Uint8Array | undefined {
    const client = this.#entries.get(id)?.approved?.client;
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
    if (approved.problem !== undefined) return { state: 'stopped', reason: approved.problem };
    if (approved.hasDaemon && runtime.running === undefined)
      return { state: 'stopped', reason: runtime.error ?? 'not running' };
    return {
      state: 'running',
      ...(entry?.pending === undefined ? {} : { reason: 'a newer version is waiting for your yes' }),
    };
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
      const manifest = entry?.approved?.manifest ?? entry?.shown;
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
        version: view.approved?.version ?? view.pending?.version ?? '0.0.0',
        state: view.state,
        reason: view.reason,
        clientHash: entry?.approved?.client?.hash,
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
    ...(entry?.approved?.hasDaemon === true ? (['daemon'] as const) : []),
    ...(entry?.approved?.client !== undefined ? (['client'] as const) : []),
  ];
}
