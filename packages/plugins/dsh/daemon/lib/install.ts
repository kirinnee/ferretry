import { unpackPinnedArchive, type UnpackLimits } from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import { nodeMembers, nodeReleaseFor, type NodeRelease } from './release.ts';
import { PRODUCTION_RUNTIME, type DshRuntime } from './runtime.ts';
import { runsPinnedDsh } from './verify.ts';

/**
 * Where the pinned runtime is (or would be) under this plugin's own `downloads` root. One install is ONE folder,
 * `dsh/runtime-<id>/`, holding the pinned Node, the `npm` it ships and the dsh tree `npm ci` made; `dsh/current` names the folder
 * in use. A new install is built in a new folder and takes over only when `current` is replaced (one atomic, durable file
 * publish), so an install that fails or is interrupted at any step leaves the previous one exactly as it was.
 */
const BASE = 'dsh';
export const CURRENT_PATH = `${BASE}/current`;
const FOLDER = /^runtime-[0-9a-f]{16}$/u;
const SCRATCH = /^work-[0-9a-f]{16}$/u;
export const NODE_IN_RUNTIME = 'bin/node';
const NPM_IN_RUNTIME = 'lib/node_modules/npm/bin/npm-cli.js';
export const ENTRY_IN_RUNTIME = 'app/node_modules/@deepseek-ai/dsh/lib/bin.js';

/**
 * What the Node archive may become on disk: the `node` program (about 120 MiB) and the `npm` tree (tens of MiB) are what is
 * extracted. These caps sit well above that and far below anything that could fill a disk.
 */
const NODE_UNPACK_LIMITS: UnpackLimits = { totalBytes: 536_870_912, memberBytes: 402_653_184 };

/** The pinned installs this plugin made, each only when its file is really there; `undefined` for one that is not. */
export async function installedPaths(
  kernel: Pick<KernelPorts, 'roots'>,
): Promise<{ readonly node?: string; readonly entry?: string }> {
  const root = kernel.roots.root('downloads');
  const pointer = root.resolve(CURRENT_PATH);
  const named = pointer.ok ? await root.readText(pointer.value, 64).catch(() => undefined) : undefined;
  const folder = named?.trim();
  if (folder === undefined || !FOLDER.test(folder)) return {};
  const found = async (relative: string): Promise<FencedPath | undefined> => {
    const at = root.resolve(`${BASE}/${folder}/${relative}`);
    return at.ok && (await root.lstat(at.value))?.kind === 'file' ? at.value : undefined;
  };
  const [node, entry] = await Promise.all([found(NODE_IN_RUNTIME), found(ENTRY_IN_RUNTIME)]);
  return { ...(node === undefined ? {} : { node }), ...(entry === undefined ? {} : { entry }) };
}

/** The install folder (`runtime-<id>`) these programs run from; `undefined` when they are the person's own, not an install of this plugin. */
export function runtimeFolderOf(programs: readonly string[]): string | undefined {
  for (const program of programs) {
    const parts = program.split('/');
    const folder = parts.find((part, index) => FOLDER.test(part) && parts[index - 1] === BASE);
    if (folder !== undefined) return folder;
  }
  return undefined;
}

export type InstallOutcome =
  | { readonly installed: true; readonly node: string; readonly entry: string }
  | { readonly installed: false; readonly sentence: string };

const refused = (sentence: string): InstallOutcome => ({ installed: false, sentence });

/** What `npm ci` said, reduced to one fixed sentence: its own text can name paths and addresses, so none of it is ever quoted. */
function npmFailure(output: string): string {
  if (/EINTEGRITY|integrity checksum failed/iu.test(output))
    return `a package did not match the checksum Ferretry pins for dsh ${DSH_VERSION}, so nothing was run`;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|network/iu.test(output))
    return 'the npm registry could not be reached';
  return 'npm ci did not finish';
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** One install at a time per `downloads` root of this plugin, in this process: the key is the root's own `dsh` folder. */
const queues = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work);
  // What waits on this install is its outcome only: a failure here is reported to its own caller, never to the next in line.
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  try {
    return await run;
  } finally {
    if (queues.get(key) === settled) queues.delete(key);
  }
}

/**
 * Installs the pinned Node and then dsh, as one staged unit:
 *
 * 1. The pinned Node release is downloaded from nodejs.org (size and SHA-256 checked before `tar` is started) and its program and
 *    its own `npm` are unpacked into a NEW folder.
 * 2. That Node runs that `npm ci --ignore-scripts` over Ferretry's committed `package-lock.json`, with the registry forced to
 *    registry.npmjs.org, the user and global npm configuration pointed at empty files and a home of its own: the host's `npm`
 *    and `.npmrc` are never read. `npm ci` refuses any tarball whose sha512 differs from the lockfile, so no byte of dsh or of a
 *    dependency is run (or even unpacked) before it is verified.
 * 3. The unpacked tree is checked (the entry is there, the Node reports v24.23.x and the entry reports exactly the pinned dsh).
 * 4. Only then `dsh/current` is replaced, and every other install folder is removed but the one it names and those `inUse` says a dsh
 *    still runs from: dsh loads parts of itself late, so an agent that goes on over a restart needs its whole folder until it ends.
 *
 * Installs on the same root run one after another (stage, publish and sweep are one operation), so two overlapping requests can
 * never sweep each other's live runtime. Any failure removes the new folder and says why in one plain sentence; the previous
 * install, if any, is never touched. A failure of the pointer publish is judged by what the pointer NOW names (the root renames
 * first and syncs the folder after, so the pointer may already be the new one): it never removes a folder the pointer names, and
 * when it cannot tell it removes nothing. Nothing
 * here signs in to anything. npm's own fetch goes outside the kernel's network gate (a declared gap): its bytes are verified, its
 * destination is not gated.
 */
export async function installDsh(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => NodeRelease | undefined = nodeReleaseFor,
  runtime: DshRuntime = PRODUCTION_RUNTIME,
  inUse: RuntimeInUse = async () => false,
): Promise<InstallOutcome> {
  const base = kernel.roots.root('downloads').resolve(BASE);
  return await oneAtATime(base.ok ? String(base.value) : BASE, () => installOnce(kernel, pick, runtime, inUse));
}

const why = (error: unknown): string =>
  error instanceof Error ? error.message : `dsh ${DSH_VERSION} could not be installed.`;

async function installOnce(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => NodeRelease | undefined,
  runtime: DshRuntime,
  inUse: RuntimeInUse,
): Promise<InstallOutcome> {
  const machine = await kernel.spawn
    .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  const release = machine?.exitCode === 0 ? pick(machine.stdout) : undefined;
  if (release === undefined)
    return refused(
      'Ferretry has no pinned Node release for this machine; install Node 24.23 and dsh yourself and set their paths.',
    );
  const root = kernel.roots.root('downloads');
  const id = globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16);
  const at = (relative: string): FencedPath | undefined => {
    const resolved = root.resolve(relative);
    return resolved.ok ? resolved.value : undefined;
  };
  const folder = `runtime-${id}`;
  const placed = {
    stage: at(`${BASE}/${folder}`),
    node: at(`${BASE}/${folder}/${NODE_IN_RUNTIME}`),
    npm: at(`${BASE}/${folder}/${NPM_IN_RUNTIME}`),
    entry: at(`${BASE}/${folder}/${ENTRY_IN_RUNTIME}`),
    app: at(`${BASE}/${folder}/app`),
    work: at(`${BASE}/work-${id}`),
    current: at(CURRENT_PATH),
  };
  const { stage, node, npm, entry, app, work, current } = placed;
  if (
    stage === undefined ||
    node === undefined ||
    npm === undefined ||
    entry === undefined ||
    app === undefined ||
    work === undefined ||
    current === undefined
  )
    return refused('The dsh install folder could not be placed.');

  const abandon = async (sentence: string): Promise<InstallOutcome> => {
    // Best effort: a folder that cannot be removed here is swept by the next install that succeeds.
    for (const leftover of [stage, work]) await root.remove(leftover).catch(() => undefined);
    return refused(sentence);
  };
  try {
    await root.makeDirectory(stage, { mode: 0o700 });
    await root.makeDirectory(work, { mode: 0o700 });
    const unpacked = await unpackPinnedArchive(kernel, {
      label: `Node ${DSH_NODE_VERSION}`,
      pin: release,
      members: nodeMembers(release),
      destination: stage,
      strip: 1,
      limits: NODE_UNPACK_LIMITS,
    });
    if (!unpacked.installed) return await abandon(unpacked.sentence);
    for (const program of [node, npm])
      if ((await root.lstat(program))?.kind !== 'file')
        return await abandon(`The Node ${DSH_NODE_VERSION} release could not be unpacked.`);

    // The only things npm reads are in these two folders: the lockfile and an empty configuration of its own.
    const home = at(`${BASE}/work-${id}/home`);
    const userConfig = at(`${BASE}/work-${id}/user.npmrc`);
    const globalConfig = at(`${BASE}/work-${id}/global.npmrc`);
    const cache = at(`${BASE}/work-${id}/cache`);
    const packageJson = at(`${BASE}/${folder}/app/package.json`);
    const lock = at(`${BASE}/${folder}/app/package-lock.json`);
    if (
      home === undefined ||
      userConfig === undefined ||
      globalConfig === undefined ||
      cache === undefined ||
      packageJson === undefined ||
      lock === undefined
    )
      return await abandon('The dsh install folder could not be placed.');
    await root.makeDirectory(home, { mode: 0o700 });
    await root.publish(userConfig, new Uint8Array(), { mode: 0o600 });
    await root.publish(globalConfig, new Uint8Array(), { mode: 0o600 });
    await root.publish(packageJson, bytes(runtime.packageJson), { mode: 0o600 });
    await root.publish(lock, bytes(runtime.lock), { mode: 0o600 });

    const run = await kernel.spawn
      .run(
        node,
        [
          npm,
          'ci',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--no-update-notifier',
          '--loglevel=error',
          `--registry=${runtime.registry}`,
          `--userconfig=${userConfig}`,
          `--globalconfig=${globalConfig}`,
          `--cache=${cache}`,
        ],
        {
          // No variable of the host (an `npm_config_*`, a proxy, a token, `NODE_OPTIONS`) reaches npm: only these.
          inheritEnv: false,
          env: {
            PATH: node.slice(0, node.lastIndexOf('/')),
            HOME: home,
            NPM_CONFIG_REGISTRY: runtime.registry,
            NPM_CONFIG_USERCONFIG: userConfig,
            NPM_CONFIG_GLOBALCONFIG: globalConfig,
            NPM_CONFIG_CACHE: cache,
            NPM_CONFIG_IGNORE_SCRIPTS: 'true',
            NPM_CONFIG_UPDATE_NOTIFIER: 'false',
          },
          cwd: app,
          timeout: seconds(900),
        },
      )
      .catch(() => undefined);
    if (run === undefined)
      return await abandon(`The pinned Node ${DSH_NODE_VERSION} could not run its npm, so dsh was not installed.`);
    if (run.exitCode !== 0)
      return await abandon(`dsh ${DSH_VERSION} was not installed: ${npmFailure(`${run.stdout}\n${run.stderr}`)}.`);

    if ((await root.lstat(entry))?.kind !== 'file') return await abandon(`dsh ${DSH_VERSION} could not be unpacked.`);
    if (!(await runsPinnedDsh(kernel, node, entry)))
      return await abandon(
        `The installed dsh did not report ${DSH_VERSION} on Node ${DSH_NODE_VERSION}, so it was not used.`,
      );
  } catch (error) {
    return await abandon(why(error));
  }
  try {
    // THE publish: every earlier step wrote only into the new folder.
    await root.publish(current, bytes(`${folder}\n`), { mode: 0o600 });
  } catch (error) {
    // The root renames the pointer into place and only THEN syncs its folder, so a throw here may come after the new pointer is
    // already the one in use. What the pointer says now decides; the folder it may name is never removed on a guess.
    const now = await readPointer(root, current);
    if (!now.known) {
      await root.remove(work).catch(() => undefined);
      return refused(
        `dsh ${DSH_VERSION} may have been installed, but Ferretry could not read which install is in use, so nothing was removed.`,
      );
    }
    if (now.name !== folder) return await abandon(why(error));
    // The pointer names the new install, verified above: it is in use. Both folders stay; the next install tidies up.
    await root.remove(work).catch(() => undefined);
    return { installed: true, node, entry };
  }
  await sweep(root, current, folder, inUse);
  return { installed: true, node, entry };
}

/** Whether a dsh may still run from the install folder of this name: `true` also when nobody can say. */
export type RuntimeInUse = (folder: string) => Promise<boolean>;

/** What `dsh/current` says: the folder name (or nothing, when there is no pointer), or that it could not be read at all. */
type Pointer = { readonly known: true; readonly name: string | undefined } | { readonly known: false };
async function readPointer(root: RootHandle, current: FencedPath): Promise<Pointer> {
  try {
    if ((await root.lstat(current)) === undefined) return { known: true, name: undefined };
    return { known: true, name: (await root.readText(current, 64)).trim() };
  } catch {
    return { known: false };
  }
}

/**
 * Removes every install folder and scratch folder but `keep` AND the one the pointer names right now (read after the listing,
 * so an install that took over meanwhile is never undone), and but every one a dsh still runs from. A pointer that cannot be read
 * removes nothing. Best effort: a leftover only costs disk and is swept by the next install.
 */
async function sweep(root: RootHandle, current: FencedPath, keep: string, inUse: RuntimeInUse): Promise<void> {
  const base = root.resolve(BASE);
  if (!base.ok) return;
  const names = await root.list(base.value).catch(() => [] as readonly string[]);
  const named = await readPointer(root, current);
  if (!named.known) return;
  for (const name of names) {
    if (name === keep || name === named.name || !(FOLDER.test(name) || SCRATCH.test(name))) continue;
    if (FOLDER.test(name) && (await inUse(name).catch(() => true))) continue;
    const old = root.resolve(`${BASE}/${name}`);
    if (old.ok) await root.remove(old.value).catch(() => undefined);
  }
}
