import { harnessFrom } from '../lib/harnesses.ts';
import type { FencedPath, FerretId, RootEntry, RootHandle } from '@ferretry/kernel/contract';
import { posix } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretsService } from '../lib/ferrets/service.ts';
import { RelocationStubsFile } from '../../contract/state/relocation-stubs.state.ts';
import { resolveAgentAddress } from '../../contract/agent-address.ts';
import {
  hasLocalFolder,
  FERRET_READABLE_FOLDERS,
  JobKeeper,
  FerretLoopRunFiles,
  LOOP_RUN_TRANSFER_FILE,
  readTransferredLoopStamp,
  type FerretsApi,
  type FerretSummary,
  type FerretState,
  type RelocationFile,
  type RelocationSource,
} from '../../contract/index.ts';
import { parseSessionId } from '../lib/session-id.ts';
import { FerretLaunchSecretFiles } from '../../contract/state/launch-secrets.state.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';
import { loopTransferBytes } from '../lib/ferrets/loop-transfer.ts';
import { stricterLoopStamp, type TransferredLoopStamp } from '../../contract/loop-transfer.ts';

/** The journal's name in a move: it is a `history` area file, never a path below the session folder. */
const HISTORY_FILE = 'history.jsonl';
/** The most journal events one page reads; the journal is read page by page until it ends. */
const HISTORY_PAGE = 1_000;
/** The deepest folder a listing descends and the most names it walks: a session folder is a handful of folders. */
const MAX_DEPTH = 6;
const MAX_NAMES = 20_000;

type Destination = { readonly daemonId: string; readonly ferretId: string; readonly machine: string };
const within = (base: string, path: string): boolean => {
  const root = posix.resolve(base);
  const candidate = posix.resolve(path);
  return candidate === root || candidate.startsWith(root === '/' ? '/' : `${root}/`);
};

/** The daemon's one durable moved-away decision, shared by Gate, launches and the fleet's reads. */
export class RelocationFence {
  readonly loaded: Promise<void>;
  #moved: Record<string, Destination> = {};
  #readable = false;
  readonly #marked = new WeakMap<FerretSummary, FerretSummary>();
  constructor(
    private readonly state: StatePort,
    private readonly records: () => readonly {
      id: FerretId;
      name?: string;
      folder: string;
      state: FerretState;
      runtime?: string;
    }[],
  ) {
    this.loaded = (async () => {
      const read = await state.read(RelocationStubsFile);
      if (!read.ok || (read.value === undefined && (await state.version(RelocationStubsFile)) !== undefined))
        throw new Error('the moved-away stubs could not be read');
      this.#moved = read.value?.moved ?? {};
      this.#readable = true;
    })();
    void this.loaded.catch(() => undefined);
  }
  destination(id: string): Destination | undefined {
    return this.#moved[id];
  }
  get available(): boolean {
    return this.#readable;
  }
  assert(reference: string, folder?: string): void {
    const reason = this.refusal(reference, folder);
    if (reason !== undefined)
      throw new ApiError(this.#readable ? 409 : 503, reason, this.#readable ? 'moved_away' : 'fence_unavailable');
  }
  assertFolder(folder: string, parents = false): void {
    this.assert('', folder);
    if (parents)
      for (const record of this.records())
        if (this.#moved[record.id] !== undefined && within(folder, record.folder)) this.assert(record.id);
  }
  mark(summary: FerretSummary): FerretSummary {
    const movedTo = this.destination(summary.id);
    if (movedTo === undefined) return summary;
    const known = this.#marked.get(summary);
    if (known?.movedTo === movedTo) return known;
    const marked = { ...summary, movedTo };
    this.#marked.set(summary, marked);
    return marked;
  }
  /** In-process callers and bulk routes use the same fence as Gate, before the service can change a stub. */
  guard(service: FerretsService): FerretsService {
    const writes = new Set([
      'start',
      'resume',
      'stop',
      'stopHeld',
      'rename',
      'attach',
      'move',
      'revokeToken',
      'adoptTitle',
      'setCompactAt',
      'markStalled',
    ]);
    return new Proxy(service, {
      get: (target, key) => {
        const member = Reflect.get(target, key);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) => {
          try {
            if (key === 'withWorktreeMove') this.assertFolder(String(args[0]), true);
          } catch (error) {
            return Promise.reject(error);
          }
          if (writes.has(String(key))) {
            const start = key === 'start' ? (args[0] as { folder: string }) : undefined;
            try {
              this.assert(start === undefined ? String(args[0]) : '', start?.folder);
            } catch (error) {
              return Promise.reject(error);
            }
          }
          return Reflect.apply(member, target, args);
        };
      },
    });
  }
  refusal(reference: string, folder?: string): string | undefined {
    if (!this.#readable) return 'The moved-away stubs could not be checked; try again.';
    const records = this.records();
    const resolved = resolveAgentAddress(
      reference,
      records.map(each => ({ ...each, status: each.state })),
    );
    const ownId = resolved.kind === 'session' ? resolved.id : reference;
    const known = records.some(each => each.id === ownId);
    const id =
      known || folder === undefined
        ? ownId
        : records.find(each => this.#moved[each.id] !== undefined && within(each.folder, folder))?.id;
    const to = id === undefined ? undefined : this.#moved[id];
    return to === undefined ? undefined : `This ferret moved to ${to.machine} and is read-only here.`;
  }
  async protect(id: FerretId, to: Destination): Promise<void> {
    await this.loaded;
    const records = this.records();
    const source = records.find(each => each.id === id);
    if (source?.state !== 'stopped') throw new Error('only a stopped ferret can become a moved-away stub');
    if (records.some(each => each.id !== id && posix.resolve(each.folder) === posix.resolve(source.folder)))
      throw new Error('another ferret shares this folder; no source fence was written');
    const saved = await this.state.update(RelocationStubsFile, current => ({ moved: { ...current?.moved, [id]: to } }));
    if (!saved.ok) throw new Error('the moved-away stub could not be protected');
    this.#moved = saved.value.moved;
  }
}

/**
 * What a ferret holds that may leave this machine in a move (`FerretsApi.relocationSource`, C-45): its journal and the
 * three folders of its session folder an agent is already allowed to read (`FERRET_READABLE_FOLDERS`: `turns/`,
 * `channel/`, `attachments/`).
 *
 * It lists a closed set: `environment.json` (the plaintext session credential), the effect ledger, the completion
 * markers and `media/` sit beside those folders and are neither listed nor readable through the answer, whatever name a
 * caller asks for. A link is never listed and never followed; a file with a second hard link is skipped, as the kernel's
 * own copy skips it. Only Relocate is handed the member (`relocationPortFor`).
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { hooks, registry, sessionFiles, sessionStore, ready } = f;
  const keeper = () => hooks.contributions(JobKeeper)[0]?.item;
  const stampBytes = async (ferret: FerretId) => {
    const record = registry.get(ferret);
    return record === undefined
      ? undefined
      : await loopTransferBytes(f.kernel.state, record, () => f.kernel.identity.daemonId);
  };

  const walk = async (
    root: RootHandle,
    folder: string,
    depth: number,
    found: RelocationFile[],
    budget: { names: number },
  ): Promise<void> => {
    const fenced = root.resolve(folder);
    if (!fenced.ok) throw new Error(`${folder} cannot be confined to the session folder for a move`);
    let entries: readonly RootEntry[];
    try {
      entries = await root.entries(fenced.value, { strict: true });
    } catch (error) {
      // Only an absent optional top-level folder is empty. A known folder disappearing, a failed probe or an IO/permission
      // error must refuse the whole move, otherwise a successful export could silently drop attachments.
      if (
        depth === 1 &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT' &&
        (await root.lstat(fenced.value)) === undefined
      )
        return;
      throw new Error(`${folder} could not be listed for a move`, { cause: error });
    }
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (++budget.names > MAX_NAMES) throw new Error('the session has too many files to move without loss');
      const path = `${folder}/${entry.name}`;
      if (entry.kind === 'directory') {
        if (depth >= MAX_DEPTH) throw new Error(`${path} is too deep to move without loss`);
        await walk(root, path, depth + 1, found, budget);
      } else if (entry.kind === 'file' && entry.links <= 1) found.push({ area: 'session', path, size: entry.size });
    }
  };

  const journal = async (ferret: FerretId, limitBytes = 64 * 1024 * 1024): Promise<Uint8Array> => {
    const id = parseSessionId(ferret);
    const lines: string[] = [];
    let after = 0;
    let bytes = 0;
    let pages = 0;
    for (;;) {
      if (++pages > MAX_NAMES) throw new Error('the journal has too many pages to move safely');
      const page = await sessionStore.replay(id, after, HISTORY_PAGE);
      for (const event of page.events) {
        const line = JSON.stringify(event);
        bytes += new TextEncoder().encode(line).length + 1;
        if (bytes > limitBytes) throw new Error('the journal is larger than a move reads at once');
        lines.push(line);
      }
      if (!page.hasMore || page.nextSequence === undefined) break;
      if (page.nextSequence <= after) throw new Error('the journal did not advance while reading the move');
      after = page.nextSequence;
    }
    return new TextEncoder().encode(lines.map(line => `${line}\n`).join(''));
  };

  const sourceOf = (ferret: FerretId): RelocationSource => {
    const root = () => sessionFiles.root(parseSessionId(ferret));
    return {
      secretNames: async () => {
        const read = await f.kernel.state.read(FerretLaunchSecretFiles, ferret);
        if (!read.ok || read.value === undefined)
          throw new Error('this ferret’s launch secret names have not been recorded; resume it here before moving');
        return read.value.names;
      },
      files: async () => {
        const found: RelocationFile[] = [];
        const budget = { names: 0 };
        for (const folder of FERRET_READABLE_FOLDERS) await walk(root(), folder, 1, found, budget);
        found.push({ area: 'history', path: HISTORY_FILE, size: (await journal(ferret)).byteLength });
        const stamp = await stampBytes(ferret);
        if (stamp !== undefined) found.push({ area: 'session', path: LOOP_RUN_TRANSFER_FILE, size: stamp.byteLength });
        return found;
      },
      read: async (file, limitBytes) => {
        if (file.area === 'session' && file.path === LOOP_RUN_TRANSFER_FILE) {
          const stamp = await stampBytes(ferret);
          if (stamp === undefined || stamp.byteLength > limitBytes)
            throw new Error(
              'The run stamp changed or is missing from this move. Take this ferret out of the run from the app on a paired device.',
            );
          return stamp;
        }
        if (file.area === 'history') {
          if (file.path !== HISTORY_FILE) throw new Error('the journal is the one history file of a move');
          const bytes = await journal(ferret, limitBytes);
          if (bytes.byteLength > limitBytes) throw new Error('the journal is larger than a move reads at once');
          return bytes;
        }
        const top = file.path.split('/')[0] ?? '';
        if (!(FERRET_READABLE_FOLDERS as readonly string[]).includes(top))
          throw new Error('only the turns, queued messages and attachments of a ferret can be read for a move');
        const handle = root();
        const fenced = handle.resolve(file.path);
        if (!fenced.ok) throw new Error('that file is outside the ferret’s session folder');
        const lstat = await handle.lstat(fenced.value as FencedPath);
        if (lstat?.kind !== 'file' || lstat.links > 1) throw new Error('that is not a plain file of this ferret');
        if (lstat.size > limitBytes) throw new Error(`${file.path} is larger than one file of a move can be`);
        const bytes = await handle.readBytes(fenced.value, limitBytes + 1);
        if (bytes.length > limitBytes) throw new Error(`${file.path} grew beyond the move’s file limit`);
        return bytes;
      },
      busy: async () => {
        const record = registry.get(ferret);
        const reasons: string[] = [];
        if (record === undefined) return ['this machine does not know the ferret'];
        if (!hasLocalFolder(record))
          return ['this ferret lives on a linked machine, so it cannot be moved to another machine'];
        if (
          registry
            .list()
            .filter(hasLocalFolder)
            .some(other => other.id !== ferret && posix.resolve(other.folder) === posix.resolve(record.folder))
        )
          reasons.push('another ferret shares this folder; move it to a separate folder before moving machines');
        if (record.state !== 'idle' && record.state !== 'stopped')
          reasons.push('the ferret is still working; let it finish its turn first');
        const jobs = (
          await keeper()
            ?.jobs(ferret)
            .catch(() => undefined)
        )?.filter(job => job.state === 'running');
        if (jobs !== undefined && jobs.length > 0)
          reasons.push(
            `${String(jobs.length)} background job${jobs.length === 1 ? ' is' : 's are'} still running; a job cannot move`,
          );
        return reasons;
      },
      conversation: async () => {
        const record = registry.get(ferret);
        const found = record === undefined ? undefined : harnessFrom(hooks, record.harness);
        if (found === undefined || found.packConversation === undefined)
          return {
            ok: false,
            error: { reason: 'this ferret’s harness cannot pack its conversation to move it to another machine yet' },
          };
        return await found.packConversation(ferret);
      },
    };
  };

  return {
    port: {
      relocationProtect: async (ferret, to) => {
        await ready();
        await f.service.exclusive(ferret, async () => await f.relocations.protect(ferret, to));
        f.publishChanged(ferret);
      },
      relocationSource: async ferret => {
        await ready();
        return registry.get(ferret) === undefined ? undefined : sourceOf(ferret);
      },
      relocationRestore: async (ferret, files) => {
        await ready();
        return await f.service.exclusive(ferret, async () => {
          if (registry.get(ferret) === undefined)
            throw new Error('this machine does not know the ferret to restore into');
          const handle = sessionFiles.root(parseSessionId(ferret));
          // Every path is judged before the first byte is written, so a refusal leaves the folder as it was.
          const planned = files.map(file => {
            if (file.path === LOOP_RUN_TRANSFER_FILE)
              return { kind: 'stamp' as const, stamp: readTransferredLoopStamp(file.bytes) };
            const parts = file.path.split('/');
            const top = parts[0] ?? '';
            if (
              !(FERRET_READABLE_FOLDERS as readonly string[]).includes(top) ||
              parts.length < 2 ||
              parts.some(part => part === '' || part === '.' || part === '..')
            )
              throw new Error('a move restores only turns, queued messages and attachments, each below its own folder');
            const fenced = handle.resolve(file.path);
            if (!fenced.ok) throw new Error('that file is outside the ferret\u2019s session folder');
            return { kind: 'file' as const, fenced: fenced.value as FencedPath, bytes: file.bytes };
          });
          if (new Set(files.map(file => file.path)).size !== files.length)
            throw new Error('A move cannot restore the same file twice.');
          let restoreStamp: TransferredLoopStamp | undefined;
          let storedStamp: TransferredLoopStamp | undefined;
          for (const file of planned) {
            if (file.kind === 'stamp') {
              const version = await f.kernel.state.version(FerretLoopRunFiles, ferret);
              if (version !== undefined) {
                const read = await f.kernel.state.read(FerretLoopRunFiles, ferret);
                if (!read.ok || read.value === undefined)
                  throw new Error(
                    'The restored run stamp cannot be read. Take this ferret out of the run from the app on a paired device.',
                  );
                storedStamp = read.value;
              }
              const current = registry.get(ferret);
              if (current?.loopRunUnreadable)
                throw new Error(
                  'The run stamp cannot be read. Take this ferret out of the run from the app on a paired device.',
                );
              const cached: TransferredLoopStamp | undefined =
                current?.loopRun === undefined
                  ? undefined
                  : { ...current.loopRun, home: current.loopRun.home ?? f.kernel.identity.daemonId, state: 'active' };
              restoreStamp = stricterLoopStamp(stricterLoopStamp(storedStamp, cached), file.stamp);
            } else if ((await handle.lstat(file.fenced)) !== undefined)
              throw new Error('a file of the move already exists in the new ferret, so nothing more was written');
          }
          if (restoreStamp !== undefined) {
            if (restoreStamp !== storedStamp) await f.kernel.state.write(FerretLoopRunFiles, restoreStamp, ferret);
            const current = registry.get(ferret);
            if (current !== undefined) {
              const { loopRun: _old, loopRunUnreadable: _bad, ...rest } = current;
              registry.put({
                ...rest,
                ...(restoreStamp.state === 'active'
                  ? {
                      loopRun: {
                        task: restoreStamp.task,
                        generation: restoreStamp.generation,
                        home: restoreStamp.home,
                      },
                    }
                  : {}),
              });
            }
          }
          for (const file of planned) {
            if (file.kind !== 'stamp') await handle.publish(file.fenced, file.bytes, { exclusive: true, mode: 0o600 });
          }
        });
      },
    },
  };
}

/** Only Relocate is handed `relocationSource` and `relocationRestore`: it reads session files no other plugin may. */
export function relocationPortFor(needer: string, port: Partial<FerretsApi>): Partial<FerretsApi> {
  const { relocationSource, relocationRestore, relocationProtect, ...rest } = port;
  if (needer !== 'relocate') return rest;
  return {
    ...rest,
    ...(relocationSource === undefined ? {} : { relocationSource }),
    ...(relocationRestore === undefined ? {} : { relocationRestore }),
    ...(relocationProtect === undefined ? {} : { relocationProtect }),
  };
}

export default { id: 'relocation-source', register } satisfies FerretsFeature;
