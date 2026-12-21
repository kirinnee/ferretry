import type { RegistrySignedProvenance, RegistryProvenance } from '../../../contract/wire/index.ts';
import type { ItemRuntime } from '../../../daemon/lib/item-runtime.ts';
type FleetAccountChange = Parameters<ItemRuntime['propose']>[0];
type FleetAccountChangeView = Awaited<ReturnType<ItemRuntime['propose']>>;
type FleetRegistryInstallChange = Parameters<ItemRuntime['installRegistryItem']>[0];
type FleetRuntimeRegistry = Awaited<ReturnType<ItemRuntime['runtimes']>>;
type FleetLayeredProfileRegistry = Awaited<ReturnType<ItemRuntime['profiles']>>;
import type {
  RegistryInstalled,
  RegistryInstallPreview,
  RegistryInstall,
  RegistryInstallPrefsRequest,
  RegistryInstallPreviewRequest,
  RegistryPublicInstallPreviewRequest,
  RegistryInstallRequest,
  RegistryInstallScope,
  RegistryInstallTarget,
  SignedRegistryItemVersions,
} from '../../../daemon/lib/boundary.ts';
import type { DaemonIdentity } from '../../../daemon/lib/relay-wire/index.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import {
  type RegistryCaller,
  RegistryInstallService,
  type RegistryInstallServiceDeps,
} from '../../../daemon/lib/registry-installs/service.ts';
import {
  type RegistryInstallState,
  type RegistryInstallStore,
  EMPTY_REGISTRY_INSTALL_STATE,
} from '../../../daemon/lib/registry-installs/store.ts';
import {
  type ProjectSkillFiles,
  type RuntimeSkillAssets,
  SkillFolderChanged,
  SkillFolderRefused,
  type SkillFolderChange,
  type SkillFilesReading,
  type SkillFolderReading,
} from '../../../daemon/lib/registry-installs/ports.ts';
import {
  type RegistryInstallPrefsState,
  type RegistryInstallPrefsStore,
  EMPTY_REGISTRY_INSTALL_PREFS,
} from '../../../daemon/lib/registry-installs/prefs.ts';
import {
  EMPTY_FIRST_SEEN,
  type FirstSeenState,
  type FirstSeenStore,
} from '../../../daemon/lib/registry-installs/first-seen.ts';
import { RegistryPreviews } from '../../../daemon/lib/registry-installs/previews.ts';
import type { FreshStepUpContext } from '../../../daemon/lib/item-runtime.ts';
import {
  McpProjectFileChanged,
  type McpProjectFileReading,
  type McpProjectFiles,
} from '../../../daemon/lib/project-mcp.ts';
import { crypto, publish, type Published } from '../../support/registry-fixtures.ts';

export const GOVERNANCE = { governed: false } as unknown as CallerGovernance;
export const STEP_UP: FreshStepUpContext = { claim: () => false, agent: false };
export const ROOT = '/work/app';
const CALLER: RegistryCaller = { id: 'device:dev_a', mayListSecrets: true };

/** The service as ONE caller sees it: the caller is fixed, so a case reads as the two steps it is. */
class AsCaller {
  constructor(
    private readonly inner: RegistryInstallService,
    readonly caller: RegistryCaller,
  ) {}

  async preview(
    scope: RegistryInstallScope,
    request: RegistryInstallPreviewRequest,
  ): Promise<
    RegistryInstallPreview & {
      provenance: RegistrySignedProvenance;
      publisher: NonNullable<RegistryInstallPreview['publisher']>;
    }
  > {
    const preview = await this.inner.preview(scope, request, this.caller);
    if (preview.provenance.source !== 'registry' || preview.publisher === undefined)
      throw new Error('expected a verified registry preview');
    return { ...preview, provenance: preview.provenance, publisher: preview.publisher };
  }
  previewPublic(
    scope: RegistryInstallScope,
    request: RegistryPublicInstallPreviewRequest,
  ): Promise<RegistryInstallPreview> {
    return this.inner.previewPublic(scope, request, this.caller);
  }

  apply(
    scope: RegistryInstallScope,
    request: RegistryInstallRequest,
    governance: CallerGovernance | undefined,
    _stepUp?: FreshStepUpContext,
  ): Promise<RegistryInstalled> {
    return this.inner.apply(scope, request, this.caller, governance);
  }

  setPrefs(
    scope: RegistryInstallScope,
    installId: string,
    request: RegistryInstallPrefsRequest,
  ): Promise<RegistryInstall> {
    return this.inner.setPrefs(scope, installId, request);
  }

  list: RegistryInstallService['list'] = () => this.inner.list();
  remove: RegistryInstallService['remove'] = (scope, installId, governance, stepUp) =>
    this.inner.remove(scope, installId, governance, stepUp);
}

const sha = async (text: string): Promise<string> =>
  Array.from(await crypto.sha256(new TextEncoder().encode(text)), byte => byte.toString(16).padStart(2, '0')).join('');

class MemoryStore implements RegistryInstallStore {
  state: RegistryInstallState = EMPTY_REGISTRY_INSTALL_STATE;
  writes = 0;
  async read(): Promise<RegistryInstallState> {
    return structuredClone(this.state);
  }

  async write(state: RegistryInstallState): Promise<void> {
    this.writes += 1;
    this.state = structuredClone(state);
  }
}

class MemoryPrefs implements RegistryInstallPrefsStore {
  state: RegistryInstallPrefsState = EMPTY_REGISTRY_INSTALL_PREFS;
  failWrite: Error | undefined;
  failRead: Error | undefined;
  async read(): Promise<RegistryInstallPrefsState> {
    if (this.failRead !== undefined) throw this.failRead;
    return structuredClone(this.state);
  }

  async write(state: RegistryInstallPrefsState): Promise<void> {
    if (this.failWrite !== undefined) throw this.failWrite;
    this.state = structuredClone(state);
  }
}

class MemoryFirstSeen implements FirstSeenStore {
  state: FirstSeenState = EMPTY_FIRST_SEEN;
  async read(): Promise<FirstSeenState> {
    return structuredClone(this.state);
  }

  async write(state: FirstSeenState): Promise<void> {
    this.state = structuredClone(state);
  }
}

class FakeMcpFiles implements McpProjectFiles {
  text: string | null = null;
  version = 0;
  failRead: Error | undefined;
  racing = false;
  reads = 0;
  /** Runs at the start of each read, with how many there have been: a file that moves between two reads. */
  onRead: ((reads: number) => void) | undefined;
  async read(): Promise<McpProjectFileReading> {
    this.reads += 1;
    this.onRead?.(this.reads);
    if (this.failRead !== undefined) throw this.failRead;
    return { text: this.text, etag: this.text === null ? null : `e${this.version}` };
  }

  async replace(_path: string, text: string, expected: string | null): Promise<string> {
    const current = this.text === null ? null : `e${this.version}`;
    if (this.racing || expected !== current) throw new McpProjectFileChanged();
    this.text = text;
    this.version += 1;
    return `e${this.version}`;
  }
}

/** A folder store that hashes like the real adapter, so the service compares real hashes. */
class FakeFolders {
  readonly folders = new Map<string, Map<string, string>>();
  refuse: string | undefined;
  fail: Error | undefined;
  racing = false;
  /** Paths whose bytes are "too large" for the bounded read. */
  readonly tooLarge = new Set<string>();
  failReadFiles: Error | undefined;

  async readFiles(key: string, paths: readonly string[]): Promise<SkillFilesReading> {
    if (this.failReadFiles !== undefined) throw this.failReadFiles;
    const files = new Map<string, string>();
    const tooLarge: string[] = [];
    for (const path of paths) {
      const text = this.folders.get(key)?.get(path);
      if (text === undefined) continue;
      if (this.tooLarge.has(path)) tooLarge.push(path);
      else files.set(path, text);
    }
    return { files, tooLarge };
  }

  async read(key: string): Promise<SkillFolderReading> {
    if (this.fail !== undefined) throw this.fail;
    if (this.refuse !== undefined) throw new SkillFolderRefused(this.refuse);
    const files = this.folders.get(key);
    if (files === undefined) return { exists: false, files: new Map() };
    return {
      exists: true,
      files: new Map(await Promise.all([...files].map(async ([path, text]) => [path, await sha(text)] as const))),
    };
  }

  async change(key: string, change: SkillFolderChange): Promise<void> {
    const current = await this.read(key);
    for (const [path, expected] of change.expected)
      if (this.racing || (current.files.get(path) ?? null) !== expected) throw new SkillFolderChanged();
    const files = this.folders.get(key) ?? new Map<string, string>();
    for (const file of change.write) files.set(file.path, file.content);
    for (const path of change.remove) files.delete(path);
    if (files.size === 0) this.folders.delete(key);
    else this.folders.set(key, files);
  }
}

class FakeProjectSkills implements ProjectSkillFiles {
  constructor(readonly folders: FakeFolders) {}
  inspect(root: string, folder: string): Promise<SkillFolderReading> {
    return this.folders.read(`${root}/${folder}`);
  }

  apply(root: string, folder: string, change: SkillFolderChange): Promise<void> {
    return this.folders.change(`${root}/${folder}`, change);
  }

  read(root: string, folder: string, paths: readonly string[]): Promise<SkillFilesReading> {
    return this.folders.readFiles(`${root}/${folder}`, paths);
  }
}

class FakeRuntimeSkills implements RuntimeSkillAssets {
  constructor(readonly folders: FakeFolders) {}
  inspect(name: string): Promise<SkillFolderReading> {
    return this.folders.read(`runtime/${name}`);
  }

  read(name: string, paths: readonly string[]): Promise<SkillFilesReading> {
    return this.folders.readFiles(`runtime/${name}`, paths);
  }

  async remove(name: string, expected: ReadonlyMap<string, string | null>): Promise<void> {
    await this.folders.change(`runtime/${name}`, { write: [], remove: [...expected.keys()], expected });
  }
}

interface FakeComponent {
  name: string;
  detail?: unknown;
  installedFrom?: { digest: string };
}

/** A component as the fleet hands it back: the record itself, with where it came from. */
const asStored = (component: FakeComponent | undefined): unknown =>
  component === undefined
    ? undefined
    : {
        ...(component.detail as object),
        ...(component.installedFrom === undefined ? {} : { installedFrom: component.installedFrom }),
      };

class FakeFleet {
  readonly proposed: (FleetAccountChange | FleetRegistryInstallChange)[] = [];
  readonly applied: string[] = [];
  readonly components = new Map<'mcp' | 'skills', FakeComponent[]>([
    ['mcp', []],
    ['skills', []],
  ]);
  failApply: Error | undefined;

  constructor(private readonly assets: FakeFolders) {}

  readonly api: RegistryInstallServiceDeps['fleet'] = {
    mcpUse: async () => ({ everywhere: false, profiles: [] }),
    runtimes: async () =>
      ({
        format: 'version-2',
        runtimes: [
          { id: 'rt-claude', name: 'claude-work', profile: 'work', harness: 'claude-code' },
          { id: 'rt-codex', name: 'codex-work', profile: 'work', harness: 'codex' },
          { id: 'rt-orphan', name: 'orphan', profile: 'gone', harness: 'claude-code' },
          { id: 'rt-third', name: 'third-work', profile: 'work', harness: 'fake-third' },
        ],
      }) as unknown as FleetRuntimeRegistry,
    profiles: async () =>
      ({
        format: 'version-2',
        profiles: [{ name: 'work' }, { name: 'play' }],
      }) as unknown as FleetLayeredProfileRegistry,
    storedComponent: async (kind, name) =>
      asStored(this.components.get(kind)?.find(component => component.name === name)),
    propose: async change => {
      this.proposed.push(change);
      return { id: `change-${this.proposed.length}` } as FleetAccountChangeView;
    },
    installRegistryItem: async change => {
      this.proposed.push(change);
      this.applied.push(`change-${this.proposed.length}`);
      if (this.failApply !== undefined) throw this.failApply;
      const kind = change.component.kind === 'mcp' ? 'mcp' : 'skills';
      const list = (this.components.get(kind) ?? []).filter(component => component.name !== change.name);
      const stored: FakeComponent = {
        name: change.name,
        detail: change.component,
        installedFrom: change.installedFrom,
      };
      list.push(stored);
      this.components.set(kind, list);
      for (const file of change.files) {
        const folder = this.assets.folders.get(`runtime/${change.name}`) ?? new Map<string, string>();
        folder.set(file.path, file.content);
        this.assets.folders.set(`runtime/${change.name}`, folder);
      }
      return { outcome: { outcome: 'executed', executor: 'setup', summary: 'done' }, component: asStored(stored) };
    },
    apply: async id => {
      this.applied.push(id);
      if (this.failApply !== undefined) throw this.failApply;
      const change = this.proposed[Number(id.slice('change-'.length)) - 1] as FleetAccountChange;
      if (change.kind === 'component.remove')
        this.components.set(
          change.componentKind as 'mcp' | 'skills',
          (this.components.get(change.componentKind as 'mcp' | 'skills') ?? []).filter(
            component => component.name !== change.name,
          ),
        );
      return { outcome: 'executed', executor: 'setup', summary: 'done' };
    },
  };
}

export interface Rig {
  readonly service: AsCaller;
  /** The service itself, for a case that is about who is calling. */
  readonly inner: RegistryInstallService;
  as(caller: RegistryCaller): AsCaller;
  readonly store: MemoryStore;
  readonly prefs: MemoryPrefs;
  readonly firstSeen: MemoryFirstSeen;
  readonly mcp: FakeMcpFiles;
  readonly folders: FakeFolders;
  readonly fleet: FakeFleet;
  readonly previews: RegistryPreviews;
  readonly clock: { now: number };
  secrets: Set<string>;
  /** How many times the service asked the Vault for the names of the machine's secrets. */
  secretNameReads: number;
  roots: string[];
}

export function rig(
  options: {
    maxKept?: number;
    fleet?: RegistryInstallServiceDeps['fleet'];
    parts?: RegistryInstallServiceDeps['parts'];
    publicReader?: RegistryInstallServiceDeps['publicReader'];
    inventory?: RegistryInstallServiceDeps['inventory'];
    pulls?: RegistryInstallServiceDeps['pulls'];
    relisted?: RegistryInstallServiceDeps['relisted'];
  } = {},
): Rig {
  const store = new MemoryStore();
  const prefs = new MemoryPrefs();
  const firstSeen = new MemoryFirstSeen();
  const mcp = new FakeMcpFiles();
  const folders = new FakeFolders();
  const fleet = new FakeFleet(folders);
  const packageRuntimes = fleet.api.runtimes;
  const clock = { now: Date.parse('2026-10-31T10:00:00.000Z') };
  const previews = new RegistryPreviews(600_000, options.maxKept);
  let minted = 0;
  const state: Rig = {
    store,
    prefs,
    firstSeen,
    mcp,
    folders,
    fleet,
    previews,
    clock,
    secrets: new Set(['ACME_TOKEN_OWN', 'OTHER']),
    secretNameReads: 0,
    roots: [ROOT, '/work/app/'],
    service: undefined as unknown as AsCaller,
    inner: undefined as unknown as RegistryInstallService,
    as: undefined as unknown as Rig['as'],
  };
  const service = new RegistryInstallService(
    {
      crypto,
      store,
      prefs,
      firstSeen,
      projectRoots: async () => state.roots,
      mcpFiles: mcp,
      skillFiles: new FakeProjectSkills(folders),
      runtimeSkills: new FakeRuntimeSkills(folders),
      fleet: options.fleet ?? fleet.api,
      ...(options.parts === undefined ? {} : { parts: options.parts }),
      ...(options.publicReader === undefined ? {} : { publicReader: options.publicReader }),
      ...(options.inventory === undefined ? {} : { inventory: options.inventory }),
      ...(options.pulls === undefined ? {} : { pulls: options.pulls }),
      ...(options.relisted === undefined ? {} : { relisted: options.relisted }),
      ...(options.parts === undefined
        ? {}
        : {
            packageTargets: async () => ({
              projectRoots: state.roots,
              runtimes: (await packageRuntimes()).runtimes,
            }),
          }),
      secretNames: async () => {
        state.secretNameReads += 1;
        return state.secrets;
      },
      now: () => clock.now,
      mint: prefix => {
        minted += 1;
        return `${prefix}_${String(minted).padStart(22, 'a')}`;
      },
    },
    previews,
  );
  return Object.assign(state, {
    service: new AsCaller(service, CALLER),
    inner: service,
    as: (caller: RegistryCaller) => new AsCaller(service, caller),
  });
}

export const projectTarget = (harness: 'claude' | 'codex' = 'claude', projectRoot = ROOT): RegistryInstallTarget => ({
  scope: 'project',
  projectRoot,
  harness,
});
export const runtimeTarget = (runtime = 'claude-work', profile = 'work'): RegistryInstallTarget => ({
  scope: 'runtime',
  runtime,
  profile,
});

export async function request(
  identity: DaemonIdentity,
  item: Published['items'][number],
  target: RegistryInstallTarget,
  options: {
    revision?: number;
    registryId?: string;
    allowOlder?: true;
    replaceEdited?: true;
    signedVersions?: SignedRegistryItemVersions;
  } = {},
): Promise<RegistryInstallPreviewRequest> {
  const published = await publish(identity, [item], options);
  return {
    signedManifest: published.signedManifest,
    item,
    target,
    ...(options.allowOlder === true ? { allowOlder: true as const } : {}),
    ...(options.replaceEdited === true ? { replaceEdited: true as const } : {}),
    ...(options.signedVersions === undefined ? {} : { signedVersions: options.signedVersions }),
  };
}

/** A signed-version assertion belongs only in tests of the signed installer. */
export function signedVersion(origin: RegistryProvenance): number;
export function signedVersion(origin: RegistryProvenance | undefined): number | undefined;
export function signedVersion(origin: RegistryProvenance | undefined): number | undefined {
  if (origin === undefined) return undefined;
  if (origin.source !== 'registry') throw new Error('expected a registry origin');
  return origin.version;
}
