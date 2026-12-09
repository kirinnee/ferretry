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
import { byHarness, isHarness } from '../../lib/shared/harness.ts';
import type { FleetTokenRefreshPort } from '../../lib/credentials/token-refresh.ts';
import { PassiveUsageRecordSchema, type PassiveUsageRecord } from '../../lib/credentials/usage.ts';
import { classifyCredential, type CredentialMaterial } from '../../lib/shared/identity.ts';
import { readClaudeAuthFacts } from '../../lib/credentials/credential-status.ts';
import type { CredentialStoreCheck, CredentialStoreInspection } from '../../lib/shared/store-inspection.ts';
import { activeUsageRead, factsOfMaterial, readStoreMaterial } from './material-read.ts';
import type { AnthropicUsageProbe } from './anthropic-usage-probe.ts';
import type { CodexUsageProbe } from './codex-usage-probe.ts';

/** Said for a login kept in the person's own terminal sign-in folder (store: host): not in 5.0 yet. Their terminal's own sign-in is not touched and still works. */
export const HOST_STORE_PENDING =
  "using a login kept in your terminal's own sign-in folder (store: host) is not in 5.0 yet; the sign-in in your terminal itself still works";

/** Said for a Claude login kept in the terminal's own folder: it starts ferrets as it does in v4, and Ferretry neither reads nor signs it in. */
const HOST_CLAUDE_TERMINAL =
  'this login uses the sign-in in your terminal (store: host); Ferretry does not read or change it, so sign in or out with claude in your terminal';

/** The calls this store makes on the kernel's `credentials` root. No host-home or keychain authority exists here. */
export type OwnedLoginRoot = Pick<
  RootHandle,
  'resolve' | 'readText' | 'writeText' | 'stat' | 'lstat' | 'ensurePrivateDirectory'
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

export class OwnedLoginStore {
  readonly #base: string;
  readonly #emails = new Map<string, { readonly stamp: string; readonly email: string | undefined }>();
  /** The passive-reading write in flight for each login's file, so the next one waits for it. */
  readonly #passiveWrites = new Map<string, Promise<void>>();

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
            unavailable: byHarness(credential.harness, {
              claude: () => HOST_CLAUDE_TERMINAL,
              codex: () => HOST_STORE_PENDING,
            }),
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
    });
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
   * Records a login's passive reading where `passiveUsage` reads it: `<its owned directory>/usage.json`, exactly the
   * file `fy statusline` writes for a Claude login (one JSON line, replaced whole, `0600`). A login this daemon does
   * not own has no such file, so nothing is written for it.
   */
  async recordPassiveUsage(subject: CredentialSubject, record: PassiveUsageRecord): Promise<void> {
    const resolution = subject.resolution;
    if (resolution.store !== 'ferretry' || 'unavailable' in resolution || resolution.ownedDirectory === undefined)
      return;
    const path = this.#path(`${resolution.ownedDirectory}/usage.json`);
    // Serialised per file, so two writers cannot both read the same older record and the slower one replace the newer.
    const before = this.#passiveWrites.get(path) ?? Promise.resolve();
    const turn = before.then(async () => {
      // An older reading never replaces a newer persisted one (an exhausted login must not read as free after a restart).
      const kept = await this.#readPassive(`${resolution.ownedDirectory}/usage.json`);
      if (kept !== undefined && kept.at >= record.at) return;
      await this.root.writeText(path, `${JSON.stringify(record)}\n`);
    });
    const settled = turn.catch(() => undefined);
    this.#passiveWrites.set(path, settled);
    try {
      await turn;
    } finally {
      if (this.#passiveWrites.get(path) === settled) this.#passiveWrites.delete(path);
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
  }): CredentialStatusPorts {
    return {
      local: resolution => this.local(resolution),
      passiveUsage: async subject => {
        const resolution = subject.resolution;
        if (resolution.store !== 'ferretry' || 'unavailable' in resolution) return undefined;
        return await this.#readPassive(`${resolution.ownedDirectory}/usage.json`);
      },
      activeUsage:
        options.activeUsage ??
        (async resolution => await activeUsageRead(resolution.harness, await this.#material(resolution, []), options)),
      refresh: {
        refresh: async (target, settled) => {
          // Check now may launch a harness only inside this owned root, never on a host home.
          const home = this.#path(target.home);
          if ((await this.root.stat(home))?.kind !== 'directory')
            return { outcome: 'unavailable', reason: 'the owned login directory could not be reached' };
          // The canonical file may itself be a link; apply the root's link/device check to it too.
          await this.root.stat(this.#path(`${target.home}/auth.json`));
          return await options.refresh.refresh(target, settled);
        },
      },
      heads: new InMemoryCredentialStatusStore(),
      ...(options.secretNames === undefined ? {} : { secretNames: options.secretNames }),
      now: this.now,
      usageIntervalMs: options.usageIntervalMs,
    };
  }
}
