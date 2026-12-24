import {
  LOOP_RUN_TRANSFER_FILE,
  readTransferredLoopStamp,
  type FerretsApi,
  type HarnessKey,
  type StartRequest,
} from '@ferretry/core-ferrets/contract';
import type { Clock, Log } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { CloneCrypto, PrivateKeyHandle } from '@ferretry/std/sealing';
import { z } from 'zod';
import type { VaultApi } from '@ferretry/core-vault/contract';
import { cloneFolderName, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type {
  BeginRequest,
  ImportRequest,
  ImportResponse,
  ImportOutcome,
  Needs,
  RelocateOffer,
  TargetPreflightRequest,
  TargetPreflightResponse,
  TransferStatus,
} from '../../contract/index.ts';
import type { Checkout } from './checkout.ts';
import { approvedRemote } from './remote.ts';
import { toHex } from './hex.ts';
import { HOST_HOLDER, type Holder, type OfferBook, sameHeader } from './offer.ts';
import { BundleRefused, type OpenedBundle, openBundle } from './open-bundle.ts';
import { RelocateRefused } from './relocation.ts';
import { OfferError } from './offer.ts';
import { ImportOutcomes } from './import-outcomes.ts';

/** The ferrets this machine took from another: where each came from. The one thing the target keeps. */
interface ReceivedLedger {
  record(
    ferret: string,
    entry: { readonly daemonId: string; readonly ferretId: string; readonly at: Instant },
  ): Promise<void>;
}

/** The ferret's own record, as the source wrote it (`record.json`): only the fields a start here needs. */
const RecordSchema = z.object({
  name: z.string().min(1),
  role: z.string().optional(),
  mode: z.enum(['auto', 'interactive']).optional(),
  harness: z.string().min(1),
  runtime: z.string().optional(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  fast: z.boolean().optional(),
  title: z.string().min(1).optional(),
  secureBrowser: z.boolean().optional(),
});

export interface ImporterDeps {
  readonly crypto: CloneCrypto;
  readonly ownDaemonId: string;
  readonly clock: Pick<Clock, 'now'>;
  readonly offers: OfferBook;
  readonly ferrets: Pick<FerretsApi, 'start' | 'get' | 'harnesses' | 'relocationRestore'>;
  /** The optional neighbours: absent means that plugin is off, and a move needing it is refused with a sentence. */
  readonly projects: () => Pick<ProjectsApi, 'list'> | undefined;
  readonly gitAccounts: () => Pick<GitAccountsApi, 'list'> | undefined;
  readonly runtimes: () => Pick<RuntimesApi, 'resolve' | 'default'> | undefined;
  readonly vault: () => Pick<VaultApi, 'hasForRuntime'> | undefined;
  readonly checkout: Checkout;
  readonly received: ReceivedLedger;
  readonly log: Pick<Log, 'warn'>;
}

/** Where the ferret's repository is, found or to be made. */
type Resolved =
  | { readonly kind: 'found'; readonly repo: string }
  | { readonly kind: 'clone'; readonly url: string; readonly destination: string };

interface Evaluation {
  readonly refusals: string[];
  readonly project: TargetPreflightResponse['project'];
  readonly resolved?: Resolved;
  readonly runtime?: string;
  readonly missingSecrets: string[];
}

const joinPath = (base: string, relative: string): string =>
  relative === '.' ? base : `${base === '/' ? '' : base}/${relative}`;
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32) || 'work';
const sentence = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message !== '' ? error.message : fallback;

/**
 * The TARGET end of a move: open an offer, say what this machine can and cannot take, receive the sealed chunks, and import.
 *
 * WRITES NOTHING UNTIL IT HAS PROVED EVERYTHING it can: the offer is open, every chunk authenticates and every hash holds,
 * the harness, the runtime login, the secret names and the project are all here, and the places to write are free. Only then
 * does it write, step by step, remembering each undo; a failure takes back exactly what this import made and nothing else.
 * The one thing that cannot be taken back is the ferret's own record once a start has made it (Ferrets never deletes a
 * ferret): a start that fails leaves its stopped `start_failed` record, and every file this import made is removed.
 */
export class Importer {
  #busy = false;
  readonly #outcomes: ImportOutcomes;

  constructor(private readonly deps: ImporterDeps) {
    this.#outcomes = new ImportOutcomes(() => Date.parse(deps.clock.now()));
  }

  expire(): void {
    this.#outcomes.expire();
  }

  outcome(offerId: string, holder: Holder = HOST_HOLDER): ImportOutcome {
    const found = this.#outcomes.get(offerId, holder);
    if (found !== undefined) return found;
    // Unknown/spent (including after restart) is NEVER permission to import again.
    this.#guarded(() => this.deps.offers.check(offerId, holder));
    return { state: 'not-started' };
  }

  /** What this machine can take: nothing is written and the offer is not spent. */
  async preflight(
    offerId: string,
    request: TargetPreflightRequest,
    holder: Holder = HOST_HOLDER,
  ): Promise<TargetPreflightResponse> {
    this.#guarded(() => this.deps.offers.check(offerId, holder));
    const found = await this.#evaluate(request.needs, request.cloneInto);
    return {
      ok: found.refusals.length === 0,
      refusals: found.refusals,
      project: found.project,
      ...(found.runtime === undefined ? {} : { runtime: found.runtime }),
      missingSecrets: found.missingSecrets,
    };
  }

  /** Binds the offer to the source's signed header, so each chunk is authenticated as it arrives. */
  async begin(offerId: string, request: BeginRequest, holder: Holder = HOST_HOLDER): Promise<TransferStatus> {
    return await this.#guardedAsync(() => this.deps.offers.begin(offerId, request, holder));
  }

  /** The good chunks this machine holds for the offer: where an interrupted carrier resumes. */
  status(offerId: string, holder: Holder = HOST_HOLDER): TransferStatus {
    return this.#guarded(() => this.deps.offers.status(offerId, holder));
  }

  /** Gives the transfer up: its key and ciphertext are forgotten and the offer is spent. */
  cancel(offerId: string, holder: Holder = HOST_HOLDER): void {
    this.#guarded(() => this.deps.offers.cancel(offerId, holder));
  }

  /** Receives one sealed chunk for the offer, authenticated on arrival. It is kept in memory only. */
  async receive(offerId: string, index: number, chunk: Uint8Array, holder: Holder = HOST_HOLDER): Promise<void> {
    await this.#guardedAsync(() => this.deps.offers.receive(offerId, index, chunk, holder));
  }

  async import(offerId: string, request: ImportRequest, holder: Holder = HOST_HOLDER): Promise<ImportResponse> {
    if (this.#busy) throw new RelocateRefused(409, 'another move is being received on this machine', 'import_busy');
    this.#busy = true;
    try {
      this.#guarded(() => this.deps.offers.check(offerId, holder));
      return await this.#outcomes.run(offerId, holder, async () => {
        // From here the offer is spent, whatever happens next: one offer opens one bundle.
        const spent = this.#guarded(() => this.deps.offers.take(offerId, holder));
        if (spent.header !== undefined && !sameHeader(spent.header, request.header))
          throw new RelocateRefused(400, 'this is not the transfer the chunks were sent for', 'bundle_refused');
        const bundle = await this.#open(spent, request);
        return await this.#receive(bundle, request);
      });
    } finally {
      this.#busy = false;
    }
  }

  async #open(
    spent: {
      readonly offer: RelocateOffer;
      readonly privateKey: PrivateKeyHandle;
      readonly chunks: ReadonlyMap<number, Uint8Array>;
    },
    request: ImportRequest,
  ): Promise<OpenedBundle> {
    try {
      return await openBundle({
        crypto: this.deps.crypto,
        offer: spent.offer,
        privateKey: spent.privateKey,
        header: request.header,
        chunks: spent.chunks,
        ownDaemonId: this.deps.ownDaemonId,
        sourceDaemonId: request.sourceDaemonId,
      });
    } catch (error) {
      throw error instanceof BundleRefused ? new RelocateRefused(400, error.message, 'bundle_refused') : error;
    }
  }

  async #receive(bundle: OpenedBundle, request: ImportRequest): Promise<ImportResponse> {
    const { manifest } = bundle;
    const entry = (kind: string) => bundle.entries.find(candidate => candidate.kind === kind);
    const carriedStamp = bundle.entries.find(file => file.kind === 'session' && file.path === LOOP_RUN_TRANSFER_FILE);
    if (
      carriedStamp === undefined &&
      manifest.entries.some(file => file.kind === 'session' && file.path === LOOP_RUN_TRANSFER_FILE)
    )
      throw new RelocateRefused(
        409,
        'This move names a run stamp but does not carry it. Its work is kept: start a new ferret in its work folder yourself.',
        'bundle_refused',
      );
    const stamp = carriedStamp === undefined ? undefined : readTransferredLoopStamp(carriedStamp.bytes);
    const activeRun =
      stamp?.state === 'active' ? { task: stamp.task, generation: stamp.generation, home: stamp.home } : undefined;
    const recorded = RecordSchema.safeParse(
      (() => {
        try {
          return JSON.parse(new TextDecoder().decode(entry('ferret-record')?.bytes ?? new Uint8Array()));
        } catch {
          return undefined;
        }
      })(),
    );
    if (!recorded.success)
      throw new RelocateRefused(400, 'the bundle’s ferret record is not a record', 'bundle_refused');
    const record = recorded.data;
    if (record.harness !== manifest.needs.harness)
      throw new RelocateRefused(400, 'the bundle says two different harnesses', 'bundle_refused');
    const conversation = entry('conversation');
    if (conversation === undefined || manifest.worktree === undefined)
      throw new RelocateRefused(409, 'a move carries a ferret’s conversation and its working tree', 'move_refused');

    // Everything that can refuse, before the first write.
    const found = await this.#evaluate(manifest.needs, request.cloneInto);
    const refusal = found.refusals[0];
    if (found.resolved === undefined || refusal !== undefined)
      throw new RelocateRefused(409, found.refusals.join('; '), 'move_refused');
    const resolved = found.resolved;
    const tag = toHex(this.deps.crypto.randomBytes(4));
    const commits = entry('worktree-commits');
    if (
      commits === undefined &&
      resolved.kind === 'found' &&
      !(await this.deps.checkout.hasCommit(resolved.repo, manifest.worktree.head))
    )
      throw new RelocateRefused(
        409,
        'this project does not have the commit the ferret was on; update the project here, then move again',
        'commit_missing',
      );
    const base = resolved.kind === 'found' ? resolved.repo : resolved.destination;
    const folder = `${base}-${slug(manifest.worktree.branch ?? 'detached')}-${tag}`;
    if (!(await this.deps.checkout.isFree(folder)))
      throw new RelocateRefused(
        409,
        'the folder for the moved working tree is already taken; try again',
        'folder_taken',
      );

    let cleanup: (() => Promise<void>) | undefined;
    let quarantine = folder;
    let ferretExists = false;
    try {
      const stage = await this.deps.checkout.prepare(
        resolved.kind === 'found' ? { repo: resolved.repo } : { remote: resolved.url },
        folder,
      );
      cleanup = stage.cleanup;
      quarantine = stage.folder;
      const repo = stage.repo;
      const ref = 'refs/fy-relocate/import';
      if (commits !== undefined)
        await this.deps.checkout.importCommits(repo, commits.bytes, manifest.worktree.head, ref);
      else if (!(await this.deps.checkout.hasCommit(repo, manifest.worktree.head)))
        throw new RelocateRefused(409, 'the project does not have the moved commit', 'commit_missing');
      const changes = entry('worktree-changes');
      await this.deps.checkout.audit(repo, manifest.worktree.head, changes?.bytes);
      const wanted = manifest.worktree.branch;
      const branch =
        wanted === undefined
          ? undefined
          : (await this.deps.checkout.branchExists(resolved.kind === 'found' ? resolved.repo : repo, wanted))
            ? wanted + '-moved-' + tag
            : wanted;
      const tree = `${stage.folder}/worktree`;
      await this.deps.checkout.addWorktree(repo, tree, {
        head: manifest.worktree.head,
        ...(branch === undefined ? {} : { branch }),
      });
      if (changes !== undefined) await this.deps.checkout.applyDiff(tree, changes.bytes);
      for (const file of bundle.entries)
        if (file.kind === 'worktree-file') await this.deps.checkout.writeNewFile(tree, file.path, file.bytes);
      await this.deps.checkout.finish(repo);
      const started = await this.deps.ferrets.start(
        this.#startRequest(record, found.runtime, tree, { bytes: conversation.bytes, relPath: conversation.path }),
        { kind: 'person' },
        // Core persists a transferred active stamp before launch; post-launch session restore is only best effort.
        activeRun === undefined ? undefined : { requestId: `relocate:${request.header.offerId}`, loopRun: activeRun },
      );
      if (!started.ok) throw new RelocateRefused(409, started.error.reason, 'start_refused');
      ferretExists = true;
      const movedFrom = { daemonId: request.header.sourceDaemonId, ferretId: manifest.ferret.id };
      // The turns, queued messages and attachments the ferret had, into its own new session folder. Ferrets judges every
      // path; a refusal here leaves the running ferret and its working tree, and says so.
      let unrestored: string | undefined;
      const session = bundle.entries
        .filter(file => file.kind === 'session')
        .map(file => ({ path: file.path, bytes: file.bytes }));
      if (session.length > 0) {
        try {
          const restore = this.deps.ferrets.relocationRestore;
          if (restore === undefined) throw new Error('Ferrets cannot restore a moved ferret\u2019s turns here');
          await restore(started.value, session);
        } catch (error) {
          this.deps.log.warn('a moved ferret\u2019s turns could not be restored');
          unrestored = sentence(error, 'its turns and attachments could not be written');
        }
      }
      let unrecorded = false;
      try {
        await this.deps.received.record(started.value, { ...movedFrom, at: this.deps.clock.now() });
      } catch {
        unrecorded = true;
      }
      if (unrecorded || unrestored !== undefined) {
        const actual = await this.deps.ferrets.get(started.value).catch(() => undefined);
        const state = actual === undefined ? 'unknown' : actual.state === 'stopped' ? 'stopped' : 'running';
        return {
          ferretId: started.value,
          folder: tree,
          movedFrom,
          recovery: {
            code: unrecorded ? 'provenance_unrecorded' : 'session_unrestored',
            state,
            message: [
              unrecorded
                ? 'the ferret was imported stopped in this folder; its origin could not be saved; keep this receipt to recover it'
                : undefined,
              unrestored === undefined
                ? undefined
                : `its turns and attachments were not all restored (${unrestored}); the other machine still has every one`,
            ]
              .filter(line => line !== undefined)
              .join('; '),
          },
        };
      }
      return { ferretId: started.value, folder: tree, movedFrom };
    } catch (error) {
      if (!ferretExists && cleanup !== undefined) {
        try {
          await cleanup();
        } catch {
          this.deps.log.warn('a moved quarantine could not be removed');
          throw new RelocateRefused(
            409,
            'the move failed and its quarantine could not be removed: ' + quarantine,
            'cleanup_failed',
          );
        }
      }
      if (error instanceof RelocateRefused) throw error;
      throw new RelocateRefused(409, sentence(error, 'the move could not be received'), 'move_failed');
    }
  }

  #startRequest(
    record: z.infer<typeof RecordSchema>,
    runtime: string | undefined,
    folder: string,
    packed: { readonly bytes: Uint8Array; readonly relPath: string },
  ): StartRequest {
    return {
      name: record.name,
      harness: record.harness as HarnessKey,
      ...(runtime === undefined ? {} : { runtime }),
      folder,
      by: 'owner',
      relocated: { ...packed, pending: true },
      options: {
        teammateFallback: true,
        ...(record.mode === undefined ? {} : { mode: record.mode }),
        ...(record.model === undefined ? {} : { model: record.model }),
        ...(record.effort === undefined ? {} : { effort: record.effort }),
        ...(record.fast === undefined ? {} : { fast: record.fast }),
        ...(record.title === undefined ? {} : { title: record.title }),
        ...(record.secureBrowser === true ? { secureBrowser: true } : {}),
      },
    };
  }

  #guarded<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      throw error instanceof OfferError ? new RelocateRefused(error.status, error.message, error.code) : error;
    }
  }

  async #guardedAsync<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw error instanceof OfferError ? new RelocateRefused(error.status, error.message, error.code) : error;
    }
  }

  /** Reads only: what this machine has, and what it lacks, for a ferret that needs `needs`. */
  async #evaluate(needs: Needs, cloneInto: string | undefined): Promise<Evaluation> {
    const refusals: string[] = [];
    let project: TargetPreflightResponse['project'] = 'none';
    let resolved: Resolved | undefined;
    if (!this.deps.ferrets.harnesses().includes(needs.harness as HarnessKey))
      refusals.push(`the ${needs.harness} harness is not installed on this machine`);

    if (needs.remote === undefined)
      refusals.push('this ferret’s folder has no remote the other machine could match, so it cannot be moved');
    else if (!approvedRemote(needs.remote)) refusals.push('only an approved https or ssh project address may be moved');
    else {
      const projects = this.deps.projects();
      if (projects === undefined)
        refusals.push('Projects is off on this machine, so the ferret’s project cannot be found');
      else {
        const registered = await projects.list();
        for (const candidate of registered) {
          const repo = (candidate.repos ?? []).find(each => each.remote === needs.remote);
          if (repo !== undefined && resolved === undefined)
            resolved = { kind: 'found', repo: joinPath(candidate.path, repo.path) };
        }
        if (resolved !== undefined) project = 'found';
        else {
          const accounts = await (this.deps.gitAccounts()?.list() ?? Promise.resolve([]));
          const name = cloneFolderName(needs.remote);
          if (accounts.length === 0)
            refusals.push('no project here has this remote and this machine has no git account to clone it with');
          else if (cloneInto === undefined)
            refusals.push('no project here has this remote: choose a folder to clone it into');
          else if (name === null) refusals.push('the project’s address names no repository to clone');
          else if (!(await this.deps.checkout.isFree(joinPath(cloneInto, name))))
            refusals.push(`${joinPath(cloneInto, name)} already exists, so the project cannot be cloned there`);
          else {
            project = 'clone';
            resolved = { kind: 'clone', url: needs.remote, destination: joinPath(cloneInto, name) };
          }
        }
      }
    }

    let runtime: string | undefined;
    const runtimes = this.deps.runtimes();
    if (runtimes === undefined)
      refusals.push('Runtimes is off on this machine, so there is no login to run the ferret on');
    else {
      const wanted =
        needs.runtime === undefined ? undefined : await runtimes.resolve(needs.runtime as never, needs.harness);
      const own =
        wanted?.ok === true && wanted.runtime.harness === needs.harness
          ? wanted
          : await runtimes.resolve(undefined, needs.harness);
      if (own.ok && own.runtime.harness === needs.harness && own.runtime.launch.available) runtime = own.runtime.id;
      else
        refusals.push(
          `this machine has no ${needs.harness} login that can start a ferret${own.ok ? '' : `: ${own.sentence}`}`,
        );
    }

    const missingSecrets: string[] = [];
    if (needs.secrets.length > 0) {
      const vault = this.deps.vault();
      if (vault?.hasForRuntime === undefined || runtime === undefined) missingSecrets.push(...needs.secrets);
      else for (const name of needs.secrets) if (!(await vault.hasForRuntime(runtime, name))) missingSecrets.push(name);
      if (missingSecrets.length > 0)
        refusals.push(
          `this machine does not hold the secret${missingSecrets.length === 1 ? '' : 's'} ${missingSecrets.join(', ')}; copy ${missingSecrets.length === 1 ? 'it' : 'them'} first`,
        );
    }
    return {
      refusals,
      project,
      ...(resolved === undefined ? {} : { resolved }),
      ...(runtime === undefined ? {} : { runtime }),
      missingSecrets,
    };
  }
}
