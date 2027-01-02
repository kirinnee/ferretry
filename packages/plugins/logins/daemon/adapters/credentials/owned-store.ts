/**
 * The file-store branch of today's PlatformFleetCredentialStore and credential-facts readers, restricted to
 * Logins' own state/logins/credentials root. Material exists only inside these adapters for one read/probe.
 *
 * Every filesystem operation goes through the kernel's `credentials` internal root (§7.7): the kernel gives that root
 * to Logins alone, places its base at `<home>/state/logins/credentials`, refuses a base reached through a link, and
 * re-checks links and device files on every call. This adapter holds no filesystem authority of its own.
 */
import { dirname, relative } from 'node:path';
import type { FencedPath, RootHandle, RootLstat } from '@ferretry/kernel/contract';
import type { LoginFile } from '../../../contract/index.ts';
import {
  FleetCredentialCatalog,
  type CredentialEmailSource,
  type FleetCredentialCatalogDeps,
} from '../../lib/credentials/credentials-service.ts';
import {
  type ActiveUsageRead,
  InMemoryCredentialStatusStore,
  type CredentialStatusPorts,
  type CredentialSubject,
  type LocalCredentialFacts,
} from '../../lib/credentials/credential-status.ts';
import { resolveCredentialStore, type StoredCredentialResolution } from '../../lib/credentials/credentials.ts';
import {
  CLAUDE_SIGN_IN_FOLDER,
  ChildFolderGuard,
  CREDENTIAL_FOLDER_COUNT_CAP,
  CREDENTIAL_FOLDERS_MAX,
  CREDENTIAL_SWEEP_MAX_MS,
  CREDENTIAL_SWEEP_MAX_REMOVALS,
  cacheNamesOf,
  type CredentialFolderCount,
} from '../../lib/credentials/credential-folder.ts';
import { type ClaudeAccountIds, claudeAccountIdsOf } from '../../lib/credentials/claude-account.ts';
import { isHarness, isKind } from '../../lib/shared/harness.ts';
import type { FleetTokenRefreshPort } from '../../lib/credentials/token-refresh.ts';
import {
  lookAtHostPassive,
  type SeenSignIn,
  SeenSignInSchema,
  type SeenWindow,
} from '../../lib/credentials/host-sign-in.ts';
import { growingPassiveUsage, PassiveUsageRecordSchema, type PassiveUsageRecord } from '../../lib/credentials/usage.ts';
import { classifyCredential, type CredentialMaterial } from '../../lib/shared/identity.ts';
import { readClaudeAuthFacts } from '../../lib/credentials/credential-status.ts';
import type { CredentialStoreCheck, CredentialStoreInspection } from '../../lib/shared/store-inspection.ts';
import { activeUsageRead, factsOfMaterial, readStoreMaterial } from './material-read.ts';
import type { AnthropicUsageProbe } from './anthropic-usage-probe.ts';
import type { CodexUsageProbe } from './codex-usage-probe.ts';

/** Said for a login kept in the terminal's own folder (store: host): it starts ferrets as it does in v4, and Ferretry never signs it in or out, and reads it only for its expiry and for what is left on it. */
const hostTerminal = (harness: string): string =>
  `this login uses the sign-in in your terminal (store: host); Ferretry only reads ${
    isKind(harness, 'claude') ? 'whether it has expired and what is left on it' : 'what is left on it'
  } and never changes it, so sign in or out with ${harness} in your terminal`;

/** The calls this store makes on the kernel's `credentials` root. No host-home or keychain authority exists here. */
export type OwnedLoginRoot = Pick<
  RootHandle,
  'resolve' | 'readText' | 'writeText' | 'stat' | 'lstat' | 'ensurePrivateDirectory' | 'list' | 'entries' | 'remove'
>;

/**
 * The most a sign-in file may be before this store refuses to read it (64 KiB). A real Claude or Codex credential file is
 * a few KiB (READ: tokens + a small account block); a file past this is not one, and reading it whole on the daemon's
 * thread is the unbounded read the never-block rule forbids. Checked from the root's own stat BEFORE any read.
 */
export const MAX_SIGN_IN_FILE_BYTES = 64 * 1024;

const describe = (info: Pick<RootLstat, 'kind' | 'size' | 'modified' | 'mode' | 'links'>): string =>
  `${info.kind}:${info.size}:${String(info.modified)}:${info.mode}:${info.links}`;

/**
 * Today's credentialFileStamp (the link, and what it points at), not material: a metadata-only cache key for the
 * Claude account email, through the root's own lstat/stat. `undefined` (nothing is kept) when either look fails.
 */
async function stampOf(root: OwnedLoginRoot, path: FencedPath): Promise<string | undefined> {
  try {
    const link = await root.lstat(path);
    if (link === undefined) return 'absent';
    if (link.kind !== 'symlink') return describe(link);
    const target = await root.stat(path);
    return `${describe(link)}>${target === undefined ? 'dangling' : describe(target)}`;
  } catch {
    return undefined;
  }
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

// Copied from credential-store.ts: keep failures fixed and never quote a caught message or file contents.
function fileFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return `the file could not be read (${code ?? 'an unknown error'})`;
}

/** A login id that is one plain path segment: the only kind a usage folder is made for (an id from anywhere else never becomes a path). */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export class OwnedLoginStore {
  readonly #base: string;
  readonly #emails = new Map<string, { readonly stamp: string; readonly email: string | undefined }>();
  /** The passive-reading write in flight for each login's file, so the next one waits for it. */
  readonly #passiveWrites = new Map<string, Promise<void>>();
  /** Sweeps a login folder around every harness child Logins starts in it (never while one is still running there). */
  readonly #children = new ChildFolderGuard(folder => this.#sweep(folder));

  /**
   * `root` is `kernel.roots.root('credentials')`, and nothing else: the kernel binds that name to Logins and its base to
   * `<home>/state/logins/credentials`, and refuses a linked, foreign or missing base on every call (§7.7).
   */
  constructor(
    private readonly root: OwnedLoginRoot,
    private readonly now: () => number,
  ) {
    const base = root.resolve('');
    if (!base.ok) throw new Error('the owned login root could not be resolved');
    this.#base = base.value;
  }

  /** Preserve today's store paths, substituting state/logins for the former fleet root. Host stores stay refused. */
  catalog(
    logins: () => ReadonlyMap<string, LoginFile>,
    usedBy?: FleetCredentialCatalogDeps['usedBy'],
  ): FleetCredentialCatalog {
    return new FleetCredentialCatalog({
      logins,
      ...(usedBy === undefined ? {} : { usedBy }),
      paths: undefined,
      resolveStore: (id, credential) => {
        if (credential.store === 'host')
          return {
            harness: credential.harness,
            store: 'host',
            unavailable: hostTerminal(credential.harness),
          };
        // A login is one directory, never a path supplied by a configuration name.
        if (id.length === 0 || id === '.' || id === '..' || /[/\\\0]/u.test(id))
          return {
            harness: credential.harness,
            store: 'ferretry',
            unavailable: 'the login id is not a directory name',
          };
        return resolveCredentialStore(id, credential, { fleetRoot: dirname(this.#base), userHome: this.#base });
      },
      inspect: resolution => this.inspectStored(resolution),
      ensureDirectory: path => this.root.ensurePrivateDirectory(this.#path(path)),
      aroundChild: (folder, run) => this.#children.around(folder, run),
    });
  }

  /**
   * The harness caches in one login folder (and, for Claude, its `sign-in/` config folder) removed, by the explicit
   * allow-list in `credential-folder.ts` and nothing else. Links, devices and anything not named stay; at most
   * {@link CREDENTIAL_SWEEP_MAX_REMOVALS} removals and {@link CREDENTIAL_SWEEP_MAX_MS} milliseconds a pass. A folder that is
   * not there is nothing to sweep.
   */
  async #sweep(folder: string): Promise<void> {
    const started = this.now();
    let removed = 0;
    for (const within of ['', CLAUDE_SIGN_IN_FOLDER]) {
      const at = within === '' ? folder : `${folder}/${within}`;
      let found: Awaited<ReturnType<OwnedLoginRoot['entries']>>;
      try {
        found = await this.root.entries(this.#path(at));
      } catch {
        continue; // a folder that is not there has nothing to sweep
      }
      for (const entry of found) {
        if (removed >= CREDENTIAL_SWEEP_MAX_REMOVALS || this.now() - started > CREDENTIAL_SWEEP_MAX_MS) return;
        if (entry.kind !== 'file' && entry.kind !== 'directory') continue;
        if (cacheNamesOf([entry.name], within !== '').length === 0) continue;
        await this.root.remove(this.#path(`${at}/${entry.name}`));
        removed += 1;
      }
    }
  }

  /**
   * How many entries each login folder holds, for the doctor: a breadth-first count by `entries` (names and kinds, a link
   * is counted and never entered), stopping at {@link CREDENTIAL_FOLDER_COUNT_CAP} entries per folder, at
   * {@link CREDENTIAL_SWEEP_MAX_MS} milliseconds in all and at {@link CREDENTIAL_FOLDERS_MAX} folders. A folder whose walk
   * stopped on the time bound or skipped a folder it could not open is `capped` too: its count is a floor, and the doctor
   * says "at least". Off every request path: only the doctor asks.
   */
  async folderCounts(): Promise<readonly CredentialFolderCount[]> {
    const started = this.now();
    const counts: CredentialFolderCount[] = [];
    const ids = (await this.root.list(this.#path(this.#base))).slice(0, CREDENTIAL_FOLDERS_MAX);
    for (const id of ids) {
      if (this.now() - started > CREDENTIAL_SWEEP_MAX_MS) break;
      const folder = `${this.#base}/${id}`;
      let top: Awaited<ReturnType<OwnedLoginRoot['entries']>>;
      try {
        top = await this.root.entries(this.#path(folder));
      } catch {
        continue; // a file, a link or a folder that cannot be listed is not a login folder
      }
      let entries = top.length;
      // Whether every folder below was opened: a walk that stopped early, or skipped one, counted only a floor.
      let walked = true;
      // The folders still to open, as paths below the login folder.
      const queue: string[] = top.filter(entry => entry.kind === 'directory').map(entry => entry.name);
      for (let at = 0; at < queue.length && entries < CREDENTIAL_FOLDER_COUNT_CAP; at += 1) {
        if (this.now() - started > CREDENTIAL_SWEEP_MAX_MS) {
          walked = false;
          break;
        }
        const below = queue[at] as string;
        let found: Awaited<ReturnType<OwnedLoginRoot['entries']>>;
        try {
          found = await this.root.entries(this.#path(`${folder}/${below}`));
        } catch {
          walked = false; // what is inside it is not counted
          continue;
        }
        entries += found.length;
        for (const entry of found) if (entry.kind === 'directory') queue.push(`${below}/${entry.name}`);
      }
      counts.push({
        id,
        entries: Math.min(entries, CREDENTIAL_FOLDER_COUNT_CAP),
        capped: !walked || entries >= CREDENTIAL_FOLDER_COUNT_CAP,
        caches: cacheNamesOf(
          top.map(entry => entry.name),
          false,
        ).toSorted(),
      });
    }
    return counts;
  }

  #path(path: string): FencedPath {
    const within = relative(this.#base, path);
    if (within === '..' || within.startsWith('../') || within.startsWith('/') || within.includes('\0'))
      throw new Error('the store is outside the owned login root');
    const result = this.root.resolve(within);
    if (!result.ok) throw new Error('the owned login path was refused');
    return result.value;
  }

  #file(resolution: StoredCredentialResolution): FencedPath {
    if (resolution.store !== 'ferretry' || resolution.ownedDirectory === undefined)
      throw new Error('only an owned login store may be read');
    this.#path(resolution.ownedDirectory);
    switch (resolution.harness) {
      case 'claude':
        return this.#path(resolution.credentialFile);
      case 'codex':
        return this.#path(resolution.canonicalFile);
    }
  }

  // Today's readFileMaterial + readClaudeStoreFile + checkedFile, with every filesystem operation on the root.
  async #material(
    resolution: StoredCredentialResolution,
    checked: CredentialStoreCheck[],
  ): Promise<CredentialMaterial> {
    const path = this.#file(resolution);
    const location = `the file ${path}`;
    let material: CredentialMaterial;
    try {
      const size = (await this.root.stat(path))?.size;
      material =
        size !== undefined && size > MAX_SIGN_IN_FILE_BYTES
          ? {
              outcome: 'unreadable',
              reason: `the sign-in file is larger than ${String(MAX_SIGN_IN_FILE_BYTES / 1024)} KiB, so it was not read`,
            }
          : await readStoreMaterial(this.root, path, resolution.harness);
    } catch (error) {
      checked.push({ location, found: 'unreadable', why: fileFailure(error) });
      throw error;
    }
    if (material.outcome === 'found') checked.push({ location, found: 'present' });
    else if (material.outcome === 'absent') checked.push({ location, found: 'nothing' });
    else checked.push({ location, found: 'unreadable', why: material.reason });
    return material;
  }

  async inspectStored(resolution: StoredCredentialResolution): Promise<CredentialStoreInspection> {
    const checked: CredentialStoreCheck[] = [];
    let material: CredentialMaterial;
    try {
      material = await this.#material(resolution, checked);
    } catch (error) {
      material = { outcome: 'unreadable', reason: fileFailure(error) };
    }
    // A Claude file that says its login ENDED is not a login a ferret can start or be revived on, whatever tokens it still
    // holds: the sign-in check (start/revive) reads this, so it refuses (`signedIn: false`).
    if (isHarness(resolution, 'claude') && readClaudeAuthFacts(material).state === 'ended')
      return {
        reading: { state: 'unreadable', reason: 'the login has ended (the provider ended it); sign in again' },
        checked,
      };
    return { reading: classifyCredential(resolution.harness, material, this.now()), checked };
  }

  /**
   * Where an owned login's sign-in file is, RELATIVE to the `credentials` root: the one path a housekeeping job names
   * (the worker is granted that root and resolves it there). A store that is not an owned one is refused, as a read is.
   */
  signInFile(resolution: StoredCredentialResolution): string {
    return relative(this.#base, this.#file(resolution));
  }

  async local(resolution: StoredCredentialResolution): Promise<LocalCredentialFacts> {
    return factsOfMaterial(resolution.harness, await this.#material(resolution, []));
  }

  /** One read of a store, for the one word on what it holds (`store-kinds.ts`), which keeps nothing of it. */
  async material(resolution: StoredCredentialResolution): Promise<CredentialMaterial> {
    return await this.#material(resolution, []);
  }

  /** The text of the account file beside a Claude store, for the same word; nothing when there is none. */
  async accountText(source: CredentialEmailSource): Promise<string | undefined> {
    if (isHarness(source, 'codex')) return undefined;
    const path = this.#path(source.accountFile);
    return (await this.root.stat(path)) === undefined ? undefined : await this.root.readText(path);
  }

  /** Today's CredentialEmailReader: Codex's claims, or Claude's account file, kept only while its stamp holds. */
  async email(source: CredentialEmailSource): Promise<string | undefined> {
    if (isHarness(source, 'codex')) {
      const facts = await this.local(source.resolution).catch(() => undefined);
      return facts?.codex?.state === 'tokens' ? facts.codex.email : undefined;
    }
    const path = this.#path(source.accountFile);
    const stamp = await stampOf(this.root, path);
    const kept = this.#emails.get(path);
    if (stamp !== undefined && kept?.stamp === stamp) return kept.email;
    let email: string | undefined;
    try {
      const root = asRecord(JSON.parse(await this.root.readText(path)) as unknown);
      email = nonEmpty(asRecord(root?.oauthAccount)?.emailAddress);
    } catch {
      email = undefined;
    }
    if (stamp !== undefined) this.#emails.set(path, { stamp, email });
    return email;
  }

  /**
   * The organisation type a Claude login's account file records (`oauthAccount.organizationType`): the ONE field read besides
   * the email, and nothing else of the file (it sits beside tokens in some layouts, so no other key is ever looked at).
   * Codex has none. Not kept: it is read once per publish.
   */
  async organizationType(source: CredentialEmailSource): Promise<string | undefined> {
    if (isHarness(source, 'codex')) return undefined;
    try {
      const root = asRecord(JSON.parse(await this.root.readText(this.#path(source.accountFile))) as unknown);
      return nonEmpty(asRecord(root?.oauthAccount)?.organizationType);
    } catch {
      return undefined;
    }
  }

  /**
   * The two ids a Claude login's account file records for its account (`oauthAccount.accountUuid` and `.organizationUuid`),
   * which Claude Code compares a conversation's owner records with. Both or nothing; no other key of the file is looked at (it
   * sits beside tokens in some layouts). Codex has none.
   */
  async accountIds(source: CredentialEmailSource): Promise<ClaudeAccountIds | undefined> {
    if (isHarness(source, 'codex')) return undefined;
    try {
      return claudeAccountIdsOf(await this.root.readText(this.#path(source.accountFile)));
    } catch {
      return undefined;
    }
  }

  /**
   * The folder a login's passive reading lives in: its owned directory, or, for a login shared with the person's terminal
   * (`store: host`), a folder of its own by its id beside the owned ones. Only the reading is ever kept there: never a token,
   * never a copy of the sign-in (the sign-in stays where the terminal keeps it). `undefined`: an environment login, a store
   * that cannot be reached, or an id that is not one plain segment, so the login has no such file.
   */
  #usageFolder(subject: CredentialSubject): string | undefined {
    const resolution = subject.resolution;
    // A login kept in the terminal is decided by its id BEFORE anything else: the catalog gives every real one an "unavailable"
    // (this build has no authority over the terminal's own store), which says nothing about this folder of ours.
    // Only Claude's: the number of a terminal's Codex login is written by no one and shown nowhere (docs/design/account-model.md).
    if (resolution.store === 'host')
      return isKind(resolution.harness, 'claude') && PLAIN_ID.test(subject.id)
        ? `${this.#base}/${subject.id}`
        : undefined;
    if ('unavailable' in resolution) return undefined;
    if (resolution.store === 'ferretry') return resolution.ownedDirectory;
    return undefined;
  }

  /**
   * Records a login's passive reading where `passiveUsage` reads it: `<its usage folder>/usage.json`, exactly the file
   * `fy statusline` writes for a Claude login (one JSON line, replaced whole, `0600`; the folder `0700`). The login is the
   * SUBJECT the caller hands in, which the daemon takes from the ferret it started, never from a name in the reading: a
   * login with no usage folder gets nothing written.
   */
  async recordPassiveUsage(subject: CredentialSubject, record: PassiveUsageRecord): Promise<void> {
    // Inside one window usage only grows: an older time, an older window or a lower figure of the same window never replaces it.
    await this.#writePassive(subject, kept => growingPassiveUsage(kept, record));
  }

  /**
   * Puts a REAL read's record in the place of the stored passive one, a lower figure included (a limit reset by hand): the
   * status line's next number then counts again. Never over a passive record newer than the read.
   */
  async rebasePassiveUsage(subject: CredentialSubject, record: PassiveUsageRecord): Promise<void> {
    await this.#writePassive(subject, kept => (kept === undefined || kept.at <= record.at ? record : undefined));
  }

  async #writePassive(
    subject: CredentialSubject,
    decide: (kept: PassiveUsageRecord | undefined) => PassiveUsageRecord | undefined,
  ): Promise<void> {
    const folder = this.#usageFolder(subject);
    if (folder === undefined) return;
    if (subject.resolution.store === 'host') await this.root.ensurePrivateDirectory(this.#path(folder));
    const path = this.#path(`${folder}/usage.json`);
    // Serialised per file, so two writers cannot both read the same older record and the slower one replace the newer.
    const before = this.#passiveWrites.get(path) ?? Promise.resolve();
    const turn = before.then(async () => {
      // An older reading never replaces a newer persisted one (an exhausted login must not read as free after a restart).
      const kept = await this.#readPassive(`${folder}/usage.json`);
      const next = decide(kept);
      if (next === undefined) return;
      await this.root.writeText(path, `${JSON.stringify(next)}\n`);
    });
    const settled = turn.catch(() => undefined);
    this.#passiveWrites.set(path, settled);
    try {
      await turn;
    } finally {
      if (this.#passiveWrites.get(path) === settled) this.#passiveWrites.delete(path);
    }
  }

  /**
   * The status line's number for a login kept in the terminal, while the terminal holds the sign-in it was taken under, by the rule
   * in `host-sign-in.ts`. The digest of the sign-in (`signIn`, made by the adapter that read its file) and the windows counted for it
   * are kept beside `usage.json` as `seen-sign-in.json` (format 1: a digest and when windows reset, never a token or an address).
   * One queue for each login: the look, the decision, the removal of a refused `usage.json` and the write of the file are one step, so
   * two looks at once make one decision. A broken `seen-sign-in.json` is the same as none; a `usage.json` that is refused is removed
   * whole (it may be mixed: one window of each account), otherwise `fy statusline` keeps the old account's later reset and the new
   * account's numbers never land. Nothing is written or removed for a sign-in nobody could name (the caller does not ask).
   */
  async hostPassiveUsage(
    subject: CredentialSubject,
    signIn: string,
    proof?: readonly SeenWindow[],
  ): Promise<PassiveUsageRecord | undefined> {
    const folder = this.#usageFolder(subject);
    if (folder === undefined || subject.resolution.store !== 'host' || signIn === '') return undefined;
    const seenFile = `${folder}/seen-sign-in.json`;
    const usageFile = `${folder}/usage.json`;
    const key = this.#path(usageFile);
    const before = this.#passiveWrites.get(key) ?? Promise.resolve();
    let counted: PassiveUsageRecord | undefined;
    const turn = before.then(async () => {
      const look = lookAtHostPassive({
        kept: await this.#readSeenSignIn(seenFile),
        signIn,
        record: await this.#readPassive(usageFile),
        proof,
        now: this.now(),
      });
      if (look.write) {
        await this.root.ensurePrivateDirectory(this.#path(folder));
        await this.root.writeText(this.#path(seenFile), `${JSON.stringify(look.seen)}\n`);
      }
      if (look.refuse) await this.root.remove(key).catch(() => undefined);
      counted = look.record;
    });
    const settled = turn.catch(() => undefined);
    this.#passiveWrites.set(key, settled);
    try {
      await turn;
    } finally {
      if (this.#passiveWrites.get(key) === settled) this.#passiveWrites.delete(key);
    }
    return counted;
  }

  /** What `seen-sign-in.json` says; `undefined` when there is none or it is not a format-1 record (it is then the same as none). */
  async #readSeenSignIn(file: string): Promise<SeenSignIn | undefined> {
    try {
      const parsed = SeenSignInSchema.safeParse(JSON.parse(await this.root.readText(this.#path(file))) as unknown);
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /** The reading persisted in `file` (inside the root), or `undefined` when there is none or it cannot be read. */
  async #readPassive(file: string): Promise<PassiveUsageRecord | undefined> {
    try {
      const parsed = PassiveUsageRecordSchema.safeParse(
        JSON.parse(await this.root.readText(this.#path(file))) as unknown,
      );
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  statusPorts(options: {
    readonly anthropic: AnthropicUsageProbe;
    readonly codex: CodexUsageProbe;
    /**
     * The free read made elsewhere (the housekeeping worker), so the token is never read on this thread. Absent, it is
     * made here with the probes above.
     */
    readonly activeUsage?: (resolution: StoredCredentialResolution) => Promise<ActiveUsageRead>;
    readonly refresh: FleetTokenRefreshPort;
    readonly usageIntervalMs: number;
    /** The vault's secret NAMES (never a value): an environment login is Ready only when each name it holds is there. */
    readonly secretNames?: () => Promise<ReadonlySet<string> | undefined>;
    /** The person's own Claude sign-in file, for a `store: host` login (expiry and shape only; absent judges nothing). */
    readonly hostFacts?: CredentialStatusPorts['hostFacts'];
    /** The one free usage read of the person's own sign-in, as numbers (`host-sign-in-usage.ts`). */
    readonly hostUsage?: CredentialStatusPorts['hostUsage'];
    /** Where the last free read of each login is kept over a restart (`state/logins/record.json`). Absent: kept in memory only. */
    readonly record?: CredentialStatusPorts['record'];
  }): CredentialStatusPorts {
    return {
      local: resolution => this.local(resolution),
      rebasePassiveUsage: async (subject, record) => await this.rebasePassiveUsage(subject, record),
      hostPassiveUsage: async (subject, signIn, proof) => await this.hostPassiveUsage(subject, signIn, proof),
      passiveUsage: async subject => {
        const folder = this.#usageFolder(subject);
        return folder === undefined ? undefined : await this.#readPassive(`${folder}/usage.json`);
      },
      activeUsage:
        options.activeUsage ??
        (async resolution => await activeUsageRead(resolution.harness, await this.#material(resolution, []), options)),
      refresh: {
        prepare: async () => await options.refresh.prepare?.(),
        refresh: async (target, settled) => {
          // Check now may launch a harness only inside this owned root, never on a host home.
          const home = this.#path(target.home);
          if ((await this.root.stat(home))?.kind !== 'directory')
            return { outcome: 'unavailable', reason: 'the owned login directory could not be reached' };
          // The canonical file may itself be a link; apply the root's link/device check to it too.
          await this.root.stat(this.#path(`${target.home}/auth.json`));
          return await this.#children.around(target.home, () => options.refresh.refresh(target, settled));
        },
      },
      heads: new InMemoryCredentialStatusStore(),
      ...(options.secretNames === undefined ? {} : { secretNames: options.secretNames }),
      ...(options.hostFacts === undefined ? {} : { hostFacts: options.hostFacts }),
      ...(options.hostUsage === undefined ? {} : { hostUsage: options.hostUsage }),
      ...(options.record === undefined ? {} : { record: options.record }),
      now: this.now,
      usageIntervalMs: options.usageIntervalMs,
    };
  }
}
