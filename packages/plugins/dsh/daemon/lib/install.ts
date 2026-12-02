import { unpackPinnedArchive } from '@ferretry/core-ferrets/contract';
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
 * 4. Only then `dsh/current` is replaced, and every other install folder is removed.
 *
 * Any failure removes the new folder and says why in one plain sentence; the previous install, if any, is never touched. Nothing
 * here signs in to anything. npm's own fetch goes outside the kernel's network gate (a declared gap): its bytes are verified, its
 * destination is not gated.
 */
export async function installDsh(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => NodeRelease | undefined = nodeReleaseFor,
  runtime: DshRuntime = PRODUCTION_RUNTIME,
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
    // THE publish: every earlier step wrote only into the new folder.
    await root.publish(current, bytes(`${folder}\n`), { mode: 0o600 });
  } catch (error) {
    return await abandon(error instanceof Error ? error.message : `dsh ${DSH_VERSION} could not be installed.`);
  }
  await sweep(root, folder);
  return { installed: true, node, entry };
}

/** Removes every install folder and scratch folder but `keep`. Best effort: a leftover only costs disk and is swept next time. */
async function sweep(root: RootHandle, keep: string): Promise<void> {
  const base = root.resolve(BASE);
  if (!base.ok) return;
  const names = await root.list(base.value).catch(() => [] as readonly string[]);
  for (const name of names) {
    if (name === keep || !(FOLDER.test(name) || SCRATCH.test(name))) continue;
    const old = root.resolve(`${BASE}/${name}`);
    if (old.ok) await root.remove(old.value).catch(() => undefined);
  }
}
