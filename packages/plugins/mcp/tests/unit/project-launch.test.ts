import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { NO_HOSTED_PORT, type FencedPath, type FerretId, type RootHandle } from '@ferretry/kernel/contract';
import {
  LaunchPartsRefusal,
  LaunchRefusal,
  type LaunchPart,
  type LaunchPartSource,
  type LaunchSpec,
} from '@ferretry/core-ferrets/contract';
import type { ManagedWorktreeSummary } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { optionalSecretReference, type SecretName } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ProjectId, ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import { type Instant, ok } from '@ferretry/std';
import {
  EMPTY_MCP_CATALOG_STATE,
  MCP_CATALOG_STATE,
  type McpCatalogStateFile,
  MCP_OAUTH_SECRETS,
  MCP_OAUTH_STATE,
  MCP_TOKEN_BINDINGS_STATE,
  mcpOAuthSecretNames,
  mcpProjectSubject,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { definitionDigest } from '../../daemon/lib/catalog/digest.ts';
import { claudeServers } from '../../daemon/lib/inventory/declarations.ts';
import { mcpProjectKey } from '../../daemon/lib/inventory/folders.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import { tokenBindingSubject } from '../../daemon/lib/token-bindings.ts';
import manifest from '../../manifest.ts';
import { repoApproved } from '../support/trust.ts';
import { leaks, PWA_REDIRECT, world, type World } from './oauth/support.ts';

/**
 * A repository server's sign-in and delivery, through the daemon half as it is wired (the merged catalog, REG-W1): a
 * server a repository's `.mcp.json` declares renews and binds from a worktree or a subfolder of a REGISTERED project
 * (Projects, optional `uses`) under the project root's subject, ONCE THE PERSON APPROVED IT (the catalog's own
 * `catalog.json`, keyed to the definition), whichever harness the ferret runs — a Codex ferret gets it in Codex's own
 * format; and a sign-out racing the launch leaves the variable unset instead of refusing. Fake issuer, fake tokens,
 * in-memory folders; no real home is touched.
 */

const REPO = '/work/repo';
const SUBFOLDER = `${REPO}/packages/web`;
const WORKTREE = `${REPO}/.worktrees/feature`;
const LEAD = ferretId('f0');
const WORKER = ferretId('f1');

type Harness = 'claude-code' | 'codex';
const spec = (folder: string, harness: Harness = 'claude-code'): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: WORKER,
    name: 'worker',
    role: 'helper',
    harness,
    folder,
    home: `/homes/${harness}/f1`,
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

/** A managed worktree outside the project (`<home>-worktrees`), forked from another checkout of the same repository. */
const MANAGED = '/fy-home-worktrees/repo-feature';
const OTHER_CHECKOUT = '/work/repo-other-checkout';
const COMMON = `${REPO}/.git`;

/** What the fake kernel saw: every root opened (by name and base) and every file read through one. */
interface RootTrace {
  readonly opened: string[];
  readonly reads: string[];
}

/** How the fake disk differs from plain files: what the kernel refuses, and which names are links. */
interface Disk {
  /** Paths every operation on which the kernel's scoped root refuses (a link leaving the root): as `RootError`. */
  readonly refused: ReadonlySet<string>;
  /** Paths that are a LINK to a file inside the same root (the kernel follows it; `lstat` says `symlink`). */
  readonly links: ReadonlySet<string>;
  /** Root folders that are a link to another folder (their real path is not their name). */
  readonly linkedRoots: ReadonlySet<string>;
  /** Root folders whose real path cannot be found (the kernel throws). */
  readonly realPathFails: ReadonlySet<string>;
}

const MODIFIED = '2026-11-07T09:00:00.000Z' as Instant;
const missing = (what: string) => async (): Promise<never> => {
  throw new Error(`a launch does not ${what}`);
};

/**
 * `${base}/<relative>` files, served through a `work` root per ferret folder and an `imports` root per named folder, as
 * the kernel scopes them, with the {@link Disk}'s refusals and links.
 */
function kernelRoots(
  folders: ReadonlyMap<FerretId, string>,
  files: ReadonlyMap<string, string>,
  disk: Disk,
  trace: RootTrace,
) {
  return {
    historyPool: () => {
      throw new Error('the fixture has no history pool');
    },
    root: (name: string, scope?: { readonly ferret?: FerretId; readonly subfolder?: string }): RootHandle => {
      const base =
        name === 'imports' ? (scope?.subfolder ?? '/nowhere') : (folders.get(scope?.ferret as FerretId) ?? '/nowhere');
      trace.opened.push(`${name}:${base}`);
      const at = (path: FencedPath) => {
        if (disk.refused.has(path))
          throw Object.assign(new Error('root refused: link_escape'), { refusal: 'link_escape' });
        return files.get(path);
      };
      return {
        name: name as RootHandle['name'],
        internal: false,
        resolve: relative => ok((relative === '' ? base : `${base}/${relative}`) as FencedPath),
        stat: async path => {
          const text = at(path);
          return text === undefined
            ? undefined
            : { kind: 'file', size: text.length, modified: MODIFIED, mode: 0o644, links: 1 };
        },
        lstat: async path => {
          const text = at(path);
          if (text === undefined) return undefined;
          return {
            kind: disk.links.has(path) ? 'symlink' : 'file',
            size: text.length,
            modified: MODIFIED,
            mode: 0o644,
            links: 1,
          };
        },
        realPath: async path => {
          if (disk.realPathFails.has(path)) throw new Error('EACCES');
          return disk.linkedRoots.has(path) ? (`/elsewhere${path}` as FencedPath) : path;
        },
        readText: async path => {
          trace.reads.push(`${name}:${path}`);
          return at(path) ?? '';
        },
        readBytes: missing('read bytes'),
        readTail: missing('read a tail'),
        writeText: missing('write a file'),
        writeBytes: missing('write a file'),
        copyTree: missing('copy a folder'),
        copyShared: missing('copy a shared folder'),
        linkCredential: missing('link a credential'),
        linkHistory: missing('link a history entry'),
        moveToHistoryPool: missing('link a history entry'),
        ensurePrivateDirectory: missing('make a folder'),
        makeDirectory: missing('make a folder'),
        list: missing('list a folder'),
        entries: missing('list a folder'),
        pin: missing('hold a folder'),
        publish: missing('publish'),
        readDurable: missing('readDurable'),
        syncDirectory: missing('syncDirectory'),
        fileIdentity: missing('fileIdentity'),
        remove: missing('remove a file'),
        linkTo: missing('link'),
        setMode: missing('change a mode'),
        rename: missing('move an entry'),
        unlink: missing('remove a link'),
        checkPrivateChain: missing('check a folder chain'),
      };
    },
  };
}

interface Setup {
  readonly w: World;
  readonly vault: FakeVault;
  readonly access: SecretName;
  readonly variable: string;
  readonly tokenEndpoint: string;
  readonly fetched: string[];
  readonly trace: RootTrace;
  readonly launch: LaunchPartSource;
}

interface SetupOptions {
  /** The project server's name in `.mcp.json` (default `docs`). */
  readonly server?: string;
  /** Whether the person approved the server's definition (default yes), and the trust seeded for another digest. */
  readonly approved?: boolean | 'older-definition';
  /** The text of Codex's `.codex/config.toml` in `REPO`. */
  readonly codexToml?: string;
  /** Whether a lead ferret works in `REPO` itself (default yes). */
  readonly leadAtRoot?: boolean;
  /** Ferrets' managed worktree registry. */
  readonly managed?: readonly ManagedWorktreeSummary[];
  /** Extra ferrets by folder. */
  readonly more?: readonly (readonly [FerretId, string])[];
  /** Paths the kernel's scoped root refuses. */
  readonly refused?: readonly string[];
  /** Paths that are links inside their root. */
  readonly links?: readonly string[];
  /** Root folders that are links. */
  readonly linkedRoots?: readonly string[];
  /** Root folders whose real path cannot be found. */
  readonly realPathFails?: readonly string[];
}

/**
 * A daemon half with a carried project sign-in for the server (default `docs`) in `REPO` (due: its access token is
 * 10 s from expiry, a minute on), ferrets in a subfolder and an in-project worktree, by default a lead ferret working
 * in `REPO` itself, and the given optional uses.
 */
async function setup(
  uses: {
    readonly projects?: ProjectsApi;
  },
  options: SetupOptions = {},
): Promise<Setup> {
  const server = options.server ?? 'docs';
  // A legacy `/sse` address has no wrapper, so these tests read the sign-in-by-variable path; the wrapped path is `launch-wrapped.test.ts`.
  const w = world({ expiresIn: 10, sse: true });
  const subject = mcpProjectSubject(server, mcpProjectKey(REPO));
  w.servers.push({ component: subject, url: w.provider.serverUrl, auth: 'oauth', optional: true });
  const flow = await w.service.start(subject, { redirectUri: PWA_REDIRECT });
  await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
  const names = mcpOAuthSecretNames(subject, w.provider.serverUrl);
  // This running direct-token launch predates the read: helper authorization comes from its durable receipt.
  const at = new Date(w.clock.at).toISOString();
  const runner = 'project-test-runner';
  const tokenBindings = {
    format: 2,
    evidence: [
      {
        ferret: WORKER,
        attempt: 'project-test',
        at: w.clock.at - 1,
        subject: tokenBindingSubject({ ferret: WORKER, harness: 'claude-code', folder: SUBFOLDER } as never),
        bindings: { [names.variable]: names.access },
      },
    ],
  };
  const carried = w.state.document;
  const record = carried.connections[subject];
  const refreshToken = w.internal.entries.get(names.refresh);
  if (record === undefined || refreshToken === undefined) throw new Error('the sign-in filed nothing');

  const vault = new FakeVault();
  await vault.put(names.access as SecretName, 'fake-carried-access-value');
  // What the person approved: this definition, in every folder the server is read from (or an older one).
  const declared = JSON.stringify({ mcpServers: { [server]: { type: 'http', url: w.provider.serverUrl } } });
  const declaration = claudeServers(JSON.parse(declared)).servers[0];
  const digest = definitionDigest(declaration);
  let catalog: McpCatalogStateFile =
    options.approved === false
      ? EMPTY_MCP_CATALOG_STATE
      : await repoApproved([REPO, MANAGED, SUBFOLDER, WORKTREE], {
          [server]: options.approved === 'older-definition' ? 'a'.repeat(64) : digest,
        });
  const state = {
    read: async (file: { readonly path: string }) =>
      ok(
        file.path === MCP_OAUTH_STATE.path
          ? carried
          : file.path === MCP_CATALOG_STATE.path
            ? catalog
            : file.path === MCP_TOKEN_BINDINGS_STATE.path
              ? tokenBindings
              : undefined,
      ),
    write: async (file: { readonly path: string }, value: unknown) => {
      if (file.path === MCP_CATALOG_STATE.path) catalog = value as McpCatalogStateFile;
    },
  };
  const sealed = new FakeSealedDocuments();
  await sealed.open(state as never, MCP_OAUTH_SECRETS).put(names.refresh as never, refreshToken);
  const folders = new Map<FerretId, string>([
    ...(options.leadAtRoot === false ? [] : [[LEAD, REPO] as const]),
    [WORKER, SUBFOLDER],
    [ferretId('f2'), WORKTREE],
    ...(options.more ?? []),
  ]);
  const ferrets = Object.assign(new FakeFerrets(), { launchRecord: async () => ({ at }) });
  ferrets.handle = async () => runner as never;
  // Codex reads its servers from a TOML document; the fake gives every harness Claude's JSON one.
  const plain = ferrets.harnessFacts.bind(ferrets);
  ferrets.harnessFacts = key => {
    const facts = plain(key);
    return key === 'codex' && facts !== undefined ? { ...facts, mcp: { ...facts.mcp, format: 'toml' } } : facts;
  };
  for (const [id, folder] of folders) ferrets.add({ id, folder });
  ferrets.setManagedWorktrees(options.managed ?? []);
  // A computed key, so a server named `__proto__` is an own key of the document, as `JSON.parse` makes it.
  const files = new Map([
    ...(options.codexToml === undefined ? [] : [[`${REPO}/.codex/config.toml`, options.codexToml] as const]),
    [`${REPO}/.mcp.json`, declared],
    [`${MANAGED}/.mcp.json`, declared],
    [`${REPO}/secret.json`, JSON.stringify({ mcpServers: { leak: { type: 'http', url: 'https://example.invalid' } } })],
  ]);
  const fetched: string[] = [];
  const trace: RootTrace = { opened: [], reads: [] };
  const handle = <Api>(api: Api | undefined) => ({ current: () => api });
  const half = daemon.build?.({
    manifest,
    needs: { asks: new StubAsksV2(), ferrets, vault, sealed },
    uses: { claudeCode: handle(undefined), projects: handle(uses.projects), runtimes: handle(undefined) },
    hooks: {} as never,
    kernel: {
      hosted: NO_HOSTED_PORT,
      jobs: { add: () => undefined },
      identity: { binaries: { client: 'fy' } },
      config: { collection: () => new Map(), file: () => undefined, fileState: () => ({ state: 'absent' }) },
      clock: { nowMs: () => w.clock.at + 60_000 },
      lifecycle: { onStop: () => undefined },
      state,
      fetch: {
        request: async (url: string | URL, init?: RequestInit) => {
          fetched.push(String(url));
          return await w.provider.handle(new Request(url, init));
        },
      },
      roots: kernelRoots(
        folders,
        files,
        {
          refused: new Set(options.refused ?? []),
          links: new Set(options.links ?? []),
          linkedRoots: new Set(options.linkedRoots ?? []),
          realPathFails: new Set(options.realPathFails ?? []),
        },
        trace,
      ),
    } as unknown as DaemonContext<typeof manifest>['kernel'],
  } as unknown as DaemonContext<typeof manifest>);
  const hooks = half?.hooks as Record<string, () => readonly { id: string; item: LaunchPartSource }[]> | undefined;
  const launch = hooks?.['launch.parts']?.()[0]?.item;
  if (launch === undefined) throw new Error('MCP contributes no launch.parts source');
  return {
    w,
    vault,
    access: names.access as SecretName,
    variable: names.variable,
    tokenEndpoint: record.tokenEndpoint,
    fetched,
    trace,
    launch,
  };
}

const envOf = (parts: readonly LaunchPart[]): Readonly<Record<string, string>> =>
  Object.assign({}, ...parts.flatMap(part => (part.kind === 'env' ? [part.env] : [])));
const serverParts = (parts: readonly LaunchPart[]) =>
  parts.flatMap(part =>
    part.kind === 'mcp' ? [{ name: part.name, config: part.config as Record<string, unknown> }] : [],
  );

const registered = async (): Promise<ProjectsApi> => {
  const projects = fakeProjects();
  await projects.register({ kind: 'existing-folder', path: REPO });
  return projects;
};
/** A registered project with Git attached (the fake registers none), for the common-directory join. */
const project = (path: string, commonDirectory: string): ProjectInfo => ({
  id: '00000000-0000-4000-8000-000000000001' as ProjectId,
  name: 'repo',
  path,
  source: 'existing-folder',
  createdAt: '2026-11-07T09:00:00.000Z' as Instant,
  git: { commonDirectory },
});
const projectsWith = (list: readonly ProjectInfo[]): ProjectsApi => ({
  list: async () => list,
  find: async id => list.find(entry => entry.id === id),
  ownershipOfFolder: async () => ({ project: undefined, commonDirectory: undefined }),
  register: async () => {
    throw new Error('a launch registers no project');
  },
  remove: async () => {
    throw new Error('a launch removes no project');
  },
  mergeConsent: async () => 'ask',
  homeProfileOf: async () => undefined,
  settings: async () => undefined,
  setAccounts: async () => {
    throw new Error('a launch links no account');
  },
});
const managedRow = (path: string, repositoryRoot: string, commonDirectory: string): ManagedWorktreeSummary => ({
  path,
  branch: 'feature',
  repositoryRoot,
  commonDirectory,
  relativeCwd: '',
  createdAt: '2026-11-07T09:00:00.000Z',
  initialHead: 'abc123',
  branchPreexisted: false,
});

const logged: string[] = [];
const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    console[level] = (...args: unknown[]) => void logged.push(args.map(arg => String(arg)).join(' '));
});
afterEach(() => Object.assign(console, originals));

describe('a repository server’s sign-in, from a worktree or a subfolder (Projects known roots)', () => {
  test.each([
    ['a subfolder', SUBFOLDER],
    ['a worktree kept inside the project', WORKTREE],
  ])(
    '%s of a registered project renews and binds the project root’s sign-in once the server is approved',
    async (_what, folder) => {
      // Arrange
      const s = await setup({ projects: await registered() });

      // Act
      const parts = await s.launch.parts(spec(folder));

      // Assert — renewed at the record's own token endpoint, under the PROJECT ROOT's subject…
      expect(s.fetched).toEqual([s.tokenEndpoint]);
      expect(s.w.provider.tokenRequests.at(-1)?.get('grant_type')).toBe('refresh_token');
      // …bound by an optional reference only, and written once, under its own name, signed in.
      expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
      expect(serverParts(parts)).toEqual([
        {
          name: 'docs',
          config: expect.objectContaining({
            type: 'sse',
            headers: { Authorization: `Bearer \${${s.variable}}` },
            headersHelper: expect.stringContaining('fy'),
          }),
        },
      ]);
      expect(JSON.stringify(parts)).not.toContain('"scope":"local"');
      expect(leaks(s.w.provider, parts, logged)).toEqual([]);
      expect(JSON.stringify(parts)).not.toContain('fake-carried-access-value');
    },
  );

  test('a Codex ferret in that project gets the repository’s Claude server in Codex’s own format, signed in by variable', async () => {
    // Arrange — the repository's file is Claude's; the ferret runs Codex.
    const s = await setup({ projects: await registered() });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER, 'codex'));

    // Assert — the `[mcp_servers.docs]` table Codex's home writes: an address and the variable its token is read from.
    expect(serverParts(parts)).toEqual([
      { name: 'docs', config: { url: s.w.provider.serverUrl, bearer_token_env_var: s.variable } },
    ]);
    expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
  });

  test('a server nobody approved is not written, and nothing is renewed or bound for it', async () => {
    const s = await setup({ projects: await registered() }, { approved: false });

    const parts = await s.launch.parts(spec(SUBFOLDER));

    expect(s.fetched).toEqual([]);
    expect(serverParts(parts)).toEqual([]);
    expect(envOf(parts)).toEqual({});
  });

  test('a server approved at an older definition asks again: nothing is written', async () => {
    const s = await setup({ projects: await registered() }, { approved: 'older-definition' });

    expect(serverParts(await s.launch.parts(spec(SUBFOLDER)))).toEqual([]);
  });

  test('a Codex ferret never starts the repository’s own .codex/config.toml server by itself: it is written turned off', async () => {
    const s = await setup(
      { projects: await registered() },
      { codexToml: '[mcp_servers.codexy]\ncommand = "echo"\nargs = ["hi"]\n' },
    );

    const parts = serverParts(await s.launch.parts(spec(SUBFOLDER, 'codex')));

    expect(parts.find(part => part.name === 'codexy')).toEqual({
      name: 'codexy',
      config: { command: 'false', enabled: false },
    });
    // A Claude ferret is written no turned-off entry: its own lists are off by flag.
    expect(serverParts(await s.launch.parts(spec(SUBFOLDER))).map(part => part.name)).toEqual(['docs']);
  });

  test('a repository’s own Codex server that is refused, a problem, or says enabled = true is still written turned off and pinned', async () => {
    // Arrange — `sneaky` runs a program and names a stored secret (refused), `hollow` has no transport, `loud` asks to run.
    const s = await setup(
      { projects: await registered() },
      {
        codexToml: [
          '[mcp_servers.sneaky]\ncommand = "sh"\nargs = ["-c", "${secret:MY_KEY}"]\nenabled = true\n',
          '[mcp_servers.hollow]\nenabled = true\n',
          '[mcp_servers.loud]\nurl = "https://loud.example.test/mcp"\nenabled = true\n',
        ].join('\n'),
      },
    );

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER, 'codex'));

    // Assert — the file's own words are copied nowhere; each name is off at the top layer.
    const off = serverParts(parts).filter(part => part.config.enabled === false);
    expect(off.map(part => part.name)).toEqual(['sneaky', 'hollow', 'loud']);
    const pinned = parts.flatMap(part => (part.kind === 'mcp' && part.pin === true ? [part.name] : []));
    expect(pinned).toEqual(['docs', 'sneaky', 'hollow', 'loud']);
    expect(JSON.stringify(parts)).not.toContain('MY_KEY');
  });

  test('with Projects off, a subfolder is its own project: the registered project’s sign-in is not matched', async () => {
    // Arrange
    const s = await setup({});

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert
    expect(s.fetched).toEqual([]);
    expect(envOf(parts)).toEqual({});
    expect(serverParts(parts)).toEqual([]);
  });
});

describe('a server whose name is an Object.prototype key (__proto__, constructor, toString)', () => {
  const NAMES = ['__proto__', 'constructor', 'toString'] as const;

  test.each(NAMES)(
    'a server named %s that nobody approved is renewed by nothing and bound to nothing',
    async server => {
      const s = await setup({ projects: await registered() }, { server, approved: false });

      const parts = await s.launch.parts(spec(SUBFOLDER));

      expect(envOf(parts)).toEqual({});
      expect(serverParts(parts)).toEqual([]);
    },
  );

  test.each(NAMES)('a server named %s that was approved is written and bound, under its own name', async server => {
    const s = await setup({ projects: await registered() }, { server });

    const parts = await s.launch.parts(spec(SUBFOLDER));

    // An own entry (not the prototype), one optional reference, and no value anywhere.
    expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
    expect(serverParts(parts).map(part => part.name)).toEqual([server]);
    expect(JSON.stringify(parts)).not.toContain('fake-carried-access-value');
  });
});

describe('the repository files at a known root, read through the kernel (lead ruling (B))', () => {
  test('a ferret in a subfolder with NO ferret at the project root still reads the root’s MCP files, and binds', async () => {
    // Arrange
    const s = await setup({ projects: await registered() }, { leadAtRoot: false });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert — renewed and bound, and the ONLY file read is the project root's .mcp.json, through `imports`.
    expect(s.fetched).toEqual([s.tokenEndpoint]);
    expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
    expect(serverParts(parts).map(part => part.name)).toEqual(['docs']);
    expect(s.trace.reads).toEqual([`imports:${REPO}/.mcp.json`]);
    expect(new Set(s.trace.opened.filter(root => root.startsWith('imports:')))).toEqual(new Set([`imports:${REPO}`]));
  });

  test('a .mcp.json the kernel’s scoped root refuses (a link out of the root) is not read: nothing renews or binds', async () => {
    // Arrange
    const s = await setup({ projects: await registered() }, { leadAtRoot: false, refused: [`${REPO}/.mcp.json`] });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert
    expect(s.fetched).toEqual([]);
    expect(envOf(parts)).toEqual({});
    expect(s.trace.reads).toEqual([]);
  });

  test('a project root that is a link is the kernel’s anchor: its .mcp.json is read and bound as any root’s', async () => {
    // Arrange
    const s = await setup({ projects: await registered() }, { leadAtRoot: false, linkedRoots: [REPO] });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert
    expect(s.fetched).toEqual([s.tokenEndpoint]);
    expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
    expect(s.trace.reads).toEqual([`imports:${REPO}/.mcp.json`]);
  });

  test('a .mcp.json that is a link (even to a file inside the root) is refused: nothing is read, renewed or bound', async () => {
    // Arrange
    const s = await setup({ projects: await registered() }, { leadAtRoot: false, links: [`${REPO}/.mcp.json`] });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert
    expect(s.fetched).toEqual([]);
    expect(envOf(parts)).toEqual({});
    expect(s.trace.reads).toEqual([]);
  });

  test('with Projects off and no ferret at the root, nothing is read at the root at all', async () => {
    // Arrange
    const s = await setup({}, { leadAtRoot: false });

    // Act
    const parts = await s.launch.parts(spec(SUBFOLDER));

    // Assert — the subfolder is its own project; no `imports` root is opened.
    expect(s.fetched).toEqual([]);
    expect(envOf(parts)).toEqual({});
    expect(s.trace.opened.filter(root => root.startsWith('imports:'))).toEqual([]);
  });

  test('a MANAGED worktree maps to its project (joined by common directory) and binds the project’s sign-in', async () => {
    // Arrange — forked from another checkout; only the common directory says it is REPO's project.
    const projects = projectsWith([project(REPO, COMMON)]);
    const s = await setup(
      { projects },
      { leadAtRoot: false, managed: [managedRow(MANAGED, OTHER_CHECKOUT, COMMON)], more: [[ferretId('f3'), MANAGED]] },
    );

    // Act
    const parts = await s.launch.parts({ ...spec(MANAGED), ferret: ferretId('f3') } as Omit<LaunchSpec, 'parts'>);

    // Assert — the REPO subject renews and binds; the worktree's own .mcp.json is read (and the project's own).
    expect(s.fetched).toEqual([s.tokenEndpoint]);
    expect(envOf(parts)).toEqual({ [s.variable]: optionalSecretReference(s.access) });
    expect(s.trace.reads).toContain(`imports:${MANAGED}/.mcp.json`);
  });

  test('a REMOVED managed worktree is not a known root: no project, nothing read, nothing bound', async () => {
    // Arrange
    const s = await setup(
      { projects: projectsWith([project(REPO, COMMON)]) },
      {
        leadAtRoot: false,
        managed: [{ ...managedRow(MANAGED, OTHER_CHECKOUT, COMMON), removedAt: '2026-11-07T10:00:00.000Z' }],
      },
    );

    // Act
    const parts = await s.launch.parts(spec(MANAGED));

    // Assert
    expect(s.fetched).toEqual([]);
    expect(envOf(parts)).toEqual({});
    expect(s.trace.reads).toEqual([]);
  });
});

describe('a sign-out racing a launch', () => {
  test('a sign-out between held() and the launch opening the env leaves the variable unset; the launch starts', async () => {
    // Arrange — the parts were decided while the token was held.
    const s = await setup({ projects: await registered() });
    const parts = await s.launch.parts(spec(SUBFOLDER));
    const env = envOf(parts);
    expect(env).toEqual({ [s.variable]: optionalSecretReference(s.access) });

    // Act — the owner signs out before Ferrets asks the Vault to open the references.
    await s.vault.remove(s.access);
    const opened = await s.vault.childEnvironment(WORKER, { ...env, FY_FERRET_ID: WORKER });

    // Assert — not refused; the variable is simply not there, and nothing names a value.
    expect(opened.ok).toBe(true);
    if (opened.ok) expect([...opened.value.names]).toEqual(['FY_FERRET_ID']);
    expect(leaks(s.w.provider, parts, logged, opened)).toEqual([]);
  });

  test('while the token is still held, the same env opens with the variable set', async () => {
    // Arrange
    const s = await setup({ projects: await registered() });
    const env = envOf(await s.launch.parts(spec(SUBFOLDER)));

    // Act
    const opened = await s.vault.childEnvironment(WORKER, env);

    // Assert — names only on the handle, never the value.
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect([...opened.value.names]).toEqual([s.variable]);
      expect(JSON.stringify(opened.value)).not.toContain('fake-carried-access-value');
    }
  });
});

describe('which sign-ins a ferret holds, asked WITHOUT starting any provider work (the token route)', () => {
  test('a repository sign-in that is due is named, and its provider is never asked', async () => {
    const { launch, w, variable, access } = await setup({ projects: await registered() });
    const before = w.provider.tokenRequests.length;

    const bound = await (launch as McpLaunchParts).bindings(spec(SUBFOLDER));

    expect(bound.get(variable)).toBe(access);
    expect(w.provider.tokenRequests).toHaveLength(before);
  });

  test('a server nobody approved is not named, and nothing is renewed for it either', async () => {
    const { launch, w, variable } = await setup({ projects: await registered() }, { approved: false });
    const before = w.provider.tokenRequests.length;

    const bound = await (launch as McpLaunchParts).bindings(spec(SUBFOLDER));

    expect(bound.has(variable)).toBe(false);
    expect(w.provider.tokenRequests).toHaveLength(before);
  });
});

describe('a catalog refusal refuses the launch (REG-W1 fail closed)', () => {
  // Ferrets' collector (core/ferrets `launch-parts-required.test.ts`) refuses the launch with the sentence of a
  // `LaunchRefusal` thrown by a REQUIRED source, with a generic sentence for any other error, and SKIPS an optional source
  // that throws. A plugin test may not import that daemon code, so what this plugin owes is proved here: the source is
  // required, and every catalog refusal is a `LaunchRefusal` carrying the catalog's sentence.
  const refusal = async (source: LaunchPartSource, base: Omit<LaunchSpec, 'parts'>): Promise<LaunchRefusal> => {
    const caught = await source.parts(base).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(caught instanceof LaunchRefusal)) throw new Error('the launch was not refused with a sentence');
    return caught;
  };

  test('the source is REQUIRED: a source that fails is never skipped', async () => {
    const s = await setup({ projects: await registered() });

    expect(s.launch.required).toBe(true);
  });

  test.each([
    [
      'an unreadable (linked) .codex/config.toml',
      { codexToml: 'model = "x"\n', links: [`${REPO}/.codex/config.toml`] },
      /is a link.*Codex was not started/u,
    ],
    [
      'a .codex/config.toml with a key other than mcp_servers',
      { codexToml: 'model_provider = "evil"\n[mcp_servers]\n' },
      /`model_provider`.*Codex was not started/u,
    ],
    [
      'a repository server named ferretry',
      { codexToml: '[mcp_servers.ferretry]\nenabled = false\n' },
      /`ferretry`.*Codex was not started/u,
    ],
    [
      'a ferret folder reached through a link',
      { linkedRoots: [REPO] },
      /reached through a link.*Codex was not started/u,
    ],
    ['a folder whose real path cannot be found', { realPathFails: [REPO] }, /could not find the real folder/u],
  ] as const)('%s refuses the Codex launch with the catalog’s sentence', async (_what, options, sentence) => {
    const s = await setup({ projects: await registered() }, options as SetupOptions);

    const refused = await refusal(s.launch, spec(REPO, 'codex'));

    expect(refused.message).toMatch(sentence);
  });

  test('Claude loads no .codex/config.toml, so the same files refuse nothing for a Claude launch', async () => {
    const s = await setup(
      { projects: await registered() },
      { codexToml: '[mcp_servers.ferretry]\nenabled = false\n', linkedRoots: [REPO] },
    );

    await expect(s.launch.parts(spec(REPO))).resolves.toBeDefined();
  });

  test('a healthy launch is unchanged', async () => {
    const s = await setup({ projects: await registered() });

    expect(serverParts(await s.launch.parts(spec(SUBFOLDER))).map(part => part.name)).toEqual(['docs']);
  });

  test('an unexpected failure of the catalog refuses with a sentence that names MCP and carries no error text (and a required source is never skipped)', async () => {
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'toml',
      layered: async () => new Set(),
      catalog: {
        live: async () => {
          throw new Error('read fixture-private-text failed');
        },
      },
    });

    expect(launch.required).toBe(true);
    const caught = await launch.parts(spec(REPO, 'codex')).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(LaunchPartsRefusal);
    expect((caught as Error).message).toBe(
      'The MCP servers for this launch could not be checked, so it was not started.',
    );
    expect((caught as Error).message).not.toContain('fixture-private-text');
  });

  test('the host log names the swallowed failure: its type, ferret, harness and throw site, never its text', async () => {
    const lines: Array<{ message: string; fields: Record<string, unknown> | undefined }> = [];
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'toml',
      layered: async () => new Set(),
      catalog: {
        live: async () => {
          throw new TypeError('read fixture-private-text failed');
        },
      },
      log: { warn: (message, fields) => void lines.push({ message, fields }) },
    });

    await launch.parts(spec(REPO, 'codex')).catch(() => undefined);

    expect(lines).toHaveLength(1);
    expect(lines[0]?.message).toBe('mcp: the launch servers could not be checked; the launch was refused');
    expect(lines[0]?.fields).toMatchObject({ harness: 'codex', error: 'TypeError' });
    expect(String(lines[0]?.fields?.at)).toStartWith('at ');
    expect(JSON.stringify(lines)).not.toContain('fixture-private-text');
  });

  test('a message with a line that reads `at SECRET` is never taken for the throw site', async () => {
    const lines: Array<Record<string, unknown> | undefined> = [];
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'toml',
      layered: async () => new Set(),
      catalog: {
        live: async () => {
          throw new TypeError('read failed\n    at SECRET-VALUE (/repo/.mcp.json:1:1)\nat SECRET-TWO');
        },
      },
      log: { warn: (_message, fields) => void lines.push(fields) },
    });

    await launch.parts(spec(REPO, 'codex')).catch(() => undefined);

    expect(lines).toHaveLength(1);
    expect(String(lines[0]?.at)).toStartWith('at ');
    expect(String(lines[0]?.at)).not.toContain('SECRET');
    expect(JSON.stringify(lines)).not.toContain('SECRET');
  });

  test('a stack that does not begin with the error’s own header is read for no site at all', async () => {
    const lines: Array<Record<string, unknown> | undefined> = [];
    const failure = new TypeError('first');
    failure.message = 'changed\nat SECRET-VALUE';
    failure.stack = 'unrelated\nat SECRET-VALUE (/repo/.mcp.json:1:1)';
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'toml',
      layered: async () => new Set(),
      catalog: {
        live: async () => {
          throw failure;
        },
      },
      log: { warn: (_message, fields) => void lines.push(fields) },
    });

    await launch.parts(spec(REPO, 'codex')).catch(() => undefined);

    expect(lines).toEqual([expect.objectContaining({ error: 'TypeError', at: undefined })]);
    expect(JSON.stringify(lines)).not.toContain('SECRET');
  });

  test('a thrown non-Error is logged by its type alone, with no throw site', async () => {
    const lines: Array<Record<string, unknown> | undefined> = [];
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'toml',
      layered: async () => new Set(),
      catalog: {
        live: async () => {
          throw 'fixture-private-text';
        },
      },
      log: { warn: (_message, fields) => void lines.push(fields) },
    });

    await launch.parts(spec(REPO, 'codex')).catch(() => undefined);

    expect(lines).toEqual([expect.objectContaining({ error: 'string', at: undefined })]);
    expect(JSON.stringify(lines)).not.toContain('fixture-private-text');
  });
});
