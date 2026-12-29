import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { DSH_NODE_HOST, DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import {
  CURRENT_PATH,
  ENTRY_IN_RUNTIME,
  installDsh,
  installedPaths,
  NODE_IN_RUNTIME,
  runtimeFolderOf,
} from '../../daemon/lib/install.ts';
import { NODE_RELEASES, nodeMembers, nodeReleaseFor, type NodeRelease } from '../../daemon/lib/release.ts';
import { DSH_REGISTRY, PRODUCTION_RUNTIME, type DshRuntime } from '../../daemon/lib/runtime.ts';

const body = new TextEncoder().encode('synthetic node release bytes');
const pin: NodeRelease = {
  target: 'linux-x64',
  url: `https://${DSH_NODE_HOST}/dist/v${DSH_NODE_VERSION}/node-v${DSH_NODE_VERSION}-linux-x64.tar.gz`,
  bytes: body.byteLength,
  sha256: createHash('sha256').update(body).digest('hex'),
};
const OLD = 'runtime-aaaaaaaaaaaaaaaa';
const OLD_NODE = `/downloads/dsh/${OLD}/${NODE_IN_RUNTIME}`;
const OLD_ENTRY = `/downloads/dsh/${OLD}/${ENTRY_IN_RUNTIME}`;
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const synthetic: DshRuntime = {
  packageJson: '{"name":"synthetic"}\n',
  lock: '{"lockfileVersion":3}\n',
  registry: DSH_REGISTRY,
};

interface Script {
  uname?: string;
  tarExit?: number;
  tarOmit?: 'node' | 'npm';
  /** `missing`: the Node cannot be started; a number: npm ci's exit code; `stderr`: what it printed. */
  npm?: 'missing' | number;
  npmStderr?: string;
  /** What npm ci leaves behind: the whole tree, a half-written one, or nothing. */
  npmWrites?: 'all' | 'partial' | 'none';
  nodeVersion?: string;
  entryVersion?: string;
  /** A resolve that answers no for a relative path matching this. */
  unplaceable?: RegExp;
  /**
   * A publish that throws for a path matching this (with this value). `written`: the root had already renamed the file into place
   * when it threw (its folder sync failed); `unreadable`: that, and the pointer can no longer be read.
   */
  publishFails?: { match: RegExp; error: unknown; after?: 'written' | 'unreadable' };
  /** Called (and awaited) at the start of every `list`, with its number (1 for the first). */
  onList?: (call: number) => Promise<void> | void;
  /** A remove that throws. */
  removeFails?: boolean;
  /** A list that throws. */
  listFails?: boolean;
  /** A previous install is in place (and a leftover folder of an earlier failure). */
  existing?: boolean;
  extraFolders?: readonly string[];
}

/**
 * A tiny in-memory `downloads` root, a scripted `uname`, `tar`, pinned Node (the program the install runs: `--version`, `npm-cli.js`
 * and the dsh entry) and a fetch that serves `served`. Everything the install spawns is recorded.
 */
function world(served: Uint8Array | (() => Response), script: Script = {}) {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  const put = (path: string, content: string) => files.set(path, new TextEncoder().encode(content));
  if (script.existing !== false) {
    put(OLD_NODE, 'the good node');
    put(OLD_ENTRY, 'the good dsh');
    put(`/downloads/${CURRENT_PATH}`, `${OLD}\n`);
  }
  for (const extra of script.extraFolders ?? []) put(`/downloads/dsh/${extra}/file`, 'leftover');
  const requested: string[] = [];
  const spawned: { program: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const removed: string[] = [];
  const published: string[] = [];
  const under = (prefix: string) => [...files.keys()].filter(path => path.startsWith(`${prefix}/`));
  let listed = 0;
  let unreadable: RegExp | undefined;
  const makeRoot = (name: string) => ({
    resolve: (relative: string) =>
      script.unplaceable?.test(relative) === true
        ? { ok: false as const }
        : { ok: true as const, value: `/${name}/${relative}` },
    ensurePrivateDirectory: async () => undefined,
    makeDirectory: async (path: string) => void folders.add(path),
    publish: async (path: string, bytes: Uint8Array) => {
      if (script.publishFails?.match.test(path) === true) {
        if (script.publishFails.after !== undefined) files.set(path, bytes);
        if (script.publishFails.after === 'unreadable') unreadable = script.publishFails.match;
        throw script.publishFails.error;
      }
      files.set(path, bytes);
      published.push(path);
      return { outcome: 'published' as const };
    },
    readText: async (path: string) => {
      if (unreadable?.test(path) === true) throw new Error('EIO');
      const found = files.get(path);
      if (found === undefined) throw new Error('ENOENT');
      return text(found);
    },
    lstat: async (path: string) =>
      unreadable?.test(path) === true
        ? (() => {
            throw new Error('EIO');
          })()
        : files.has(path)
          ? { kind: 'file' as const }
          : under(path).length > 0 || folders.has(path)
            ? { kind: 'directory' as const }
            : undefined,
    list: async (path: string) => {
      listed += 1;
      await script.onList?.(listed);
      if (script.listFails === true) throw new Error('EIO');
      return [...new Set(under(path).map(entry => entry.slice(path.length + 1).split('/')[0] as string))];
    },
    remove: async (path: string) => {
      removed.push(path);
      if (script.removeFails === true) throw new Error('EBUSY');
      for (const entry of under(path)) files.delete(entry);
      files.delete(path);
      folders.delete(path);
    },
  });
  const downloads = makeRoot('downloads');
  const stage = () => spawned.find(call => call.args[0] === '-xzf')?.args[3] as string | undefined;
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return typeof served === 'function' ? served() : new Response(served as unknown as BodyInit);
      },
    },
    roots: { root: (name: string) => (name === 'downloads' ? downloads : makeRoot(name)) },
    spawn: {
      run: async (program: string, args: readonly string[], options: Record<string, unknown> = {}) => {
        spawned.push({ program, args, options });
        const done = (exitCode: number, stdout = '', stderr = '') => ({ exitCode, signal: null, stdout, stderr });
        if (program === 'uname') return done(0, script.uname ?? 'Linux x86_64\n');
        if (args[0] === '--version') return done(0, `${script.nodeVersion ?? `v${DSH_NODE_VERSION}`}\n`);
        if (args[1] === '--version') return done(0, `${script.entryVersion ?? DSH_VERSION}\n`);
        // npm ci
        if (script.npm === 'missing') throw new Error('spawn ENOENT');
        const root = args[0]?.replace('/lib/node_modules/npm/bin/npm-cli.js', '') as string;
        if (script.npmWrites !== 'none') put(`${root}/app/node_modules/partial/index.js`, 'half');
        if (script.npmWrites === undefined || script.npmWrites === 'all') put(`${root}/${ENTRY_IN_RUNTIME}`, 'bin');
        return done(typeof script.npm === 'number' ? script.npm : 0, '', script.npmStderr ?? '');
      },
      runBytes: async (program: string, args: readonly string[]) => {
        spawned.push({ program, args, options: {} });
        const quiet = { signal: null, stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
        if (args[0] === '-tzf' || args[0] === '-tvzf') {
          // The archive's own listing of the requested members: the program, and the npm folder with one file in it.
          const top = args[2]?.split('/')[0] as string;
          const entries: [string, string, number][] = [
            ['-', `${top}/bin/node`, 100],
            ['d', `${top}/lib/node_modules/npm/`, 0],
            ['-', `${top}/lib/node_modules/npm/bin/npm-cli.js`, 10],
          ];
          const lines = entries.map(([kind, name, size]) =>
            args[0] === '-tzf' ? name : `${kind}rwxr-xr-x user/group ${size} 2026-01-01 00:00 ${name}`,
          );
          return { exitCode: 0, stdout: new TextEncoder().encode(lines.map(line => `${line}\n`).join('')), ...quiet };
        }
        const exitCode = script.tarExit ?? 0;
        if (exitCode === 0) {
          const dest = args[3] as string;
          if (script.tarOmit !== 'node') put(`${dest}/${NODE_IN_RUNTIME}`, 'node');
          if (script.tarOmit !== 'npm') put(`${dest}/lib/node_modules/npm/bin/npm-cli.js`, 'npm');
        }
        return {
          exitCode,
          signal: null,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return { kernel, files, requested, spawned, removed, published, stage };
}
type World = ReturnType<typeof world>;
const install = async (w: World, runtime: DshRuntime = synthetic) => await installDsh(w.kernel, () => pin, runtime);

/** The previous install is exactly as it was: the pointer, its Node, its entry, and nothing of the new folder left behind. */
function expectUntouched(w: World) {
  expect(text(w.files.get(`/downloads/${CURRENT_PATH}`))).toBe(`${OLD}\n`);
  expect(text(w.files.get(OLD_NODE))).toBe('the good node');
  expect(text(w.files.get(OLD_ENTRY))).toBe('the good dsh');
  expect([...w.files.keys()].filter(path => path.includes('/runtime-') && !path.includes(OLD))).toEqual([]);
  expect([...w.files.keys()].filter(path => path.includes('/work-'))).toEqual([]);
}

describe('installing the pinned Node and dsh as one staged unit', () => {
  test('a verified Node is unpacked with its npm, THAT Node runs npm ci over the lockfile in a scrubbed environment, and only then does the pointer move', async () => {
    const w = world(body);
    const done = await install(w);
    const stage = w.stage() as string;
    expect(done).toEqual({
      installed: true,
      node: `${stage}/${NODE_IN_RUNTIME}`,
      entry: `${stage}/${ENTRY_IN_RUNTIME}`,
    });
    expect(w.requested).toEqual([pin.url]);
    expect(w.spawned.filter(call => call.program === 'tar').map(call => call.args.slice(0, 2))).toEqual([
      ['-tzf', '-'],
      ['-tvzf', '-'],
      ['-xzf', '-'],
    ]);
    expect(w.spawned.find(call => call.args[0] === '-xzf')?.args).toEqual([
      '-xzf',
      '-',
      '-C',
      stage,
      '--no-same-owner',
      '--strip-components=1',
      ...nodeMembers(pin),
    ]);
    const work = stage.replace('/runtime-', '/work-');
    const npm = w.spawned.find(call => call.args.includes('ci'));
    expect(npm?.program).toBe(`${stage}/${NODE_IN_RUNTIME}`);
    expect(npm?.args).toEqual([
      `${stage}/lib/node_modules/npm/bin/npm-cli.js`,
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--loglevel=error',
      `--registry=${DSH_REGISTRY}`,
      `--userconfig=${work}/user.npmrc`,
      `--globalconfig=${work}/global.npmrc`,
      `--cache=${work}/cache`,
    ]);
    expect(npm?.options).toMatchObject({
      inheritEnv: false,
      cwd: `${stage}/app`,
      env: {
        PATH: `${stage}/bin`,
        HOME: `${work}/home`,
        NPM_CONFIG_REGISTRY: DSH_REGISTRY,
        NPM_CONFIG_USERCONFIG: `${work}/user.npmrc`,
        NPM_CONFIG_GLOBALCONFIG: `${work}/global.npmrc`,
        NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      },
    });
    // Nothing of the host: no host npm is ever spawned, and the only variables npm gets are those.
    expect(w.spawned.some(call => call.program === 'npm')).toBe(false);
    expect(
      Object.keys((npm?.options.env as object) ?? {}).every(
        name => name === 'PATH' || name === 'HOME' || name.startsWith('NPM_CONFIG_'),
      ),
    ).toBe(true);
    // The lockfile and package.json written are the runtime's own; the configuration npm reads is empty.
    expect(text(w.files.get(`${stage}/app/package.json`))).toBe(synthetic.packageJson);
    expect(text(w.files.get(`${stage}/app/package-lock.json`))).toBe(synthetic.lock);
    // The pointer was the LAST thing published, and the previous install and the scratch folder are gone.
    expect(w.published.at(-1)).toBe(`/downloads/${CURRENT_PATH}`);
    expect(text(w.files.get(`/downloads/${CURRENT_PATH}`))).toBe(`${stage.split('/').at(-1)}\n`);
    expect(w.files.has(OLD_NODE)).toBe(false);
    expect([...w.files.keys()].some(path => path.includes('/work-'))).toBe(false);
    expect(await installedPaths(w.kernel)).toEqual({
      node: `${stage}/${NODE_IN_RUNTIME}`,
      entry: `${stage}/${ENTRY_IN_RUNTIME}`,
    });
  });

  test('a Node whose hash differs is never unpacked, npm never runs, and the previous install is untouched', async () => {
    const w = world(new TextEncoder().encode('synthetic node release bytez'));
    expect(await install(w)).toEqual({ installed: false, sentence: expect.stringContaining('thrown away') });
    expect(w.spawned.some(call => call.program === 'tar' || call.args.includes('ci'))).toBe(false);
    expectUntouched(w);
  });

  test('a redirect, a 503 and a failed unpack each end in one sentence, remove their folder and keep the previous install', async () => {
    const redirected = world(() => new Response(null, { status: 302, headers: { location: '/elsewhere' } }));
    expect(await install(redirected)).toMatchObject({ sentence: expect.stringContaining('redirected away') });
    const down = world(() => new Response(null, { status: 503 }));
    expect(await install(down)).toEqual({
      installed: false,
      sentence: `Node ${DSH_NODE_VERSION} could not be downloaded (the server said 503).`,
    });
    const broken = world(body, { tarExit: 1 });
    expect(await install(broken)).toEqual({
      installed: false,
      sentence: `The Node ${DSH_NODE_VERSION} release could not be unpacked.`,
    });
    for (const failed of [redirected, down, broken]) {
      expect(failed.spawned.some(call => call.args.includes('ci'))).toBe(false);
      expectUntouched(failed);
    }
  });

  test('an archive that unpacks without the program, or without the npm, is refused before npm', async () => {
    for (const tarOmit of ['node', 'npm'] as const) {
      const w = world(body, { tarOmit });
      expect(await install(w)).toEqual({
        installed: false,
        sentence: `The Node ${DSH_NODE_VERSION} release could not be unpacked.`,
      });
      expect(w.spawned.some(call => call.args.includes('ci'))).toBe(false);
      expectUntouched(w);
    }
  });

  test('npm failing AFTER it began writing (a half tree on disk) keeps the previous install and says why, in a fixed sentence', async () => {
    const cases: [Script, string][] = [
      [
        { npm: 1, npmWrites: 'partial', npmStderr: 'npm ERR! code EINTEGRITY secret-looking /home/x/.npmrc' },
        `dsh ${DSH_VERSION} was not installed: a package did not match the checksum Ferretry pins for dsh ${DSH_VERSION}, so nothing was run.`,
      ],
      [
        { npm: 1, npmWrites: 'partial', npmStderr: 'npm ERR! code ENOTFOUND registry.npmjs.org' },
        `dsh ${DSH_VERSION} was not installed: the npm registry could not be reached.`,
      ],
      [{ npm: 1, npmWrites: 'partial' }, `dsh ${DSH_VERSION} was not installed: npm ci did not finish.`],
    ];
    for (const [script, sentence] of cases) {
      const w = world(body, script);
      const done = await install(w);
      expect(done).toEqual({ installed: false, sentence });
      expect(JSON.stringify(done)).not.toContain('secret-looking');
      expectUntouched(w);
    }
  });

  test('a Node that cannot run its own npm is one plain sentence, and the previous install stays', async () => {
    const w = world(body, { npm: 'missing' });
    expect(await install(w)).toEqual({
      installed: false,
      sentence: `The pinned Node ${DSH_NODE_VERSION} could not run its npm, so dsh was not installed.`,
    });
    expectUntouched(w);
  });

  test('an npm that exits cleanly but left no dsh entry, or a dsh that reports another release or Node, is not used', async () => {
    const none = world(body, { npmWrites: 'none' });
    expect(await install(none)).toEqual({ installed: false, sentence: `dsh ${DSH_VERSION} could not be unpacked.` });
    const wrongDsh = world(body, { entryVersion: '0.2.3-alpha.3' });
    expect(await install(wrongDsh)).toEqual({
      installed: false,
      sentence: `The installed dsh did not report ${DSH_VERSION} on Node ${DSH_NODE_VERSION}, so it was not used.`,
    });
    const wrongNode = world(body, { nodeVersion: 'v24.21.0' });
    expect(await install(wrongNode)).toMatchObject({
      installed: false,
      sentence: expect.stringContaining('was not used'),
    });
    for (const failed of [none, wrongDsh, wrongNode]) expectUntouched(failed);
  });

  test('a pointer that cannot be published leaves the previous install in use, with the real reason when it is an error and a plain one when it is not', async () => {
    const full = world(body, { publishFails: { match: /current$/u, error: new Error('disk full') } });
    expect(await install(full)).toEqual({ installed: false, sentence: 'disk full' });
    expectUntouched(full);
    const odd = world(body, { publishFails: { match: /package-lock/u, error: 'nope' } });
    expect(await install(odd)).toEqual({
      installed: false,
      sentence: `dsh ${DSH_VERSION} could not be installed.`,
    });
    expectUntouched(odd);
  });

  test('a machine with no pinned Node is told so and nothing is downloaded', async () => {
    const w = world(body, { uname: 'FreeBSD amd64\n' });
    expect(await installDsh(w.kernel)).toEqual({
      installed: false,
      sentence: expect.stringContaining('no pinned Node release'),
    });
    expect(w.requested).toEqual([]);
  });

  test.each([
    ['the install folder', /^dsh\/runtime-[0-9a-f]{16}$/u],
    ['the pointer', /^dsh\/current$/u],
    ['the scratch folder', /^dsh\/work-[0-9a-f]{16}$/u],
    ['npm’s home', /\/home$/u],
    ['the lockfile', /package-lock\.json$/u],
  ])(
    '%s that cannot be placed downloads nothing or stops before npm, and keeps the previous install',
    async (_name, unplaceable) => {
      const w = world(body, { unplaceable });
      expect(await install(w)).toEqual({ installed: false, sentence: 'The dsh install folder could not be placed.' });
      expect(w.spawned.some(call => call.args.includes('ci'))).toBe(false);
      expectUntouched(w);
    },
  );

  test('the folders of earlier installs and failures are swept, others are left alone, and a removal or listing that fails never fails the install', async () => {
    const w = world(body, { extraFolders: ['runtime-bbbbbbbbbbbbbbbb', 'work-cccccccccccccccc', 'notes'] });
    expect((await install(w)).installed).toBe(true);
    expect(w.files.has('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/file')).toBe(false);
    expect(w.files.has('/downloads/dsh/work-cccccccccccccccc/file')).toBe(false);
    expect(w.files.has('/downloads/dsh/notes/file')).toBe(true);
    const stuck = world(body, { removeFails: true, extraFolders: ['runtime-bbbbbbbbbbbbbbbb'] });
    expect((await install(stuck)).installed).toBe(true);
    const unlistable = world(body, { listFails: true });
    expect((await install(unlistable)).installed).toBe(true);
    // A failure whose own cleanup cannot remove its folder still answers with the real reason.
    const both = world(body, { removeFails: true, tarExit: 1 });
    expect(await install(both)).toMatchObject({
      installed: false,
      sentence: expect.stringContaining('could not be unpacked'),
    });
  });

  test('a folder a dsh still runs from stays, and so does one nobody can say it of; the rest goes', async () => {
    const [used, unsure, left] = ['runtime-bbbbbbbbbbbbbbbb', 'runtime-dddddddddddddddd', 'runtime-eeeeeeeeeeeeeeee'];
    const w = world(body, { extraFolders: [used, unsure, left, 'work-cccccccccccccccc'] });
    const asked: string[] = [];
    const done = await installDsh(
      w.kernel,
      () => pin,
      synthetic,
      async folder => {
        asked.push(folder);
        if (folder === unsure) throw new Error('the homes cannot be read');
        return folder === used;
      },
    );
    expect(done.installed).toBe(true);
    expect(w.files.has(`/downloads/dsh/${used}/file`)).toBe(true);
    expect(w.files.has(`/downloads/dsh/${unsure}/file`)).toBe(true);
    expect(w.files.has(`/downloads/dsh/${left}/file`)).toBe(false);
    expect(w.files.has(OLD_NODE)).toBe(false);
    expect(w.files.has('/downloads/dsh/work-cccccccccccccccc/file')).toBe(false);
    // Neither the new folder nor a scratch folder is asked about.
    expect(asked.sort()).toEqual([OLD, used, unsure, left].sort());
  });

  test('the default runtime is the production lockfile and pinned Node pick, so a bare call uses them', async () => {
    const w = world(body, { uname: 'Linux x86_64\n' });
    await installDsh(w.kernel);
    // The test body is not the real archive: the production pin refuses it, before anything is unpacked.
    expect(w.requested).toEqual([nodeReleaseFor('Linux x86_64')?.url as string]);
    expect(w.spawned.some(call => call.program === 'tar')).toBe(false);
  });
});

describe('a pointer publish that fails AFTER the rename (review round 2, finding 1)', () => {
  const eio = Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
  const at = (w: World) => w.stage() as string;

  test('the pointer already names the new install: it is in use, no folder is removed, and installedPaths resolves', async () => {
    const w = world(body, { publishFails: { match: /current$/u, error: eio, after: 'written' } });
    const done = await install(w);
    const stage = at(w);
    expect(done).toEqual({
      installed: true,
      node: `${stage}/${NODE_IN_RUNTIME}`,
      entry: `${stage}/${ENTRY_IN_RUNTIME}`,
    });
    // The new folder is the one the pointer names and it is intact; the previous one is kept too (a later install tidies it).
    expect(text(w.files.get(`/downloads/${CURRENT_PATH}`))).toBe(`${stage.split('/').at(-1)}\n`);
    expect(await installedPaths(w.kernel)).toEqual({
      node: done.installed ? done.node : '',
      entry: done.installed ? done.entry : '',
    });
    expect(text(w.files.get(OLD_NODE))).toBe('the good node');
    expect(w.removed).not.toContain(stage);
    expect(w.removed).not.toContain(OLD_NODE.replace(`/${NODE_IN_RUNTIME}`, ''));
    // …and the next install sweeps the old folder and keeps the one in use.
    const next = await install(world(body));
    expect(next.installed).toBe(true);
  });

  test('a later install (the pointer names the new one) tidies up the folder the failed publish kept', async () => {
    const script: Script = { publishFails: { match: /current$/u, error: eio, after: 'written' } };
    const w = world(body, script);
    const first = await install(w);
    expect(first.installed).toBe(true);
    expect([...w.files.keys()].filter(file => file.endsWith(`/${NODE_IN_RUNTIME}`))).toHaveLength(2);
    script.publishFails = undefined;
    const again = await install(w, synthetic);
    expect(again.installed).toBe(true);
    const folders = new Set(
      [...w.files.keys()].map(path => path.split('/')[3]).filter(name => name?.startsWith('runtime-')),
    );
    expect(folders.size).toBe(1);
  });

  test('a pointer that cannot be read afterwards is a failure that removes NOTHING the pointer may name', async () => {
    const w = world(body, { publishFails: { match: /current$/u, error: eio, after: 'unreadable' } });
    const done = await install(w);
    expect(done).toEqual({
      installed: false,
      sentence: `dsh ${DSH_VERSION} may have been installed, but Ferretry could not read which install is in use, so nothing was removed.`,
    });
    // Both the new folder and the previous one are still there; only the scratch folder is gone.
    expect(w.files.has(`${at(w)}/${NODE_IN_RUNTIME}`)).toBe(true);
    expect(w.files.has(OLD_NODE)).toBe(true);
    expect([...w.files.keys()].some(path => path.includes('/work-'))).toBe(false);
    expect(w.removed.filter(path => !path.includes('/work-'))).toEqual([]);
  });

  test('a publish that failed BEFORE the rename (the pointer still names the old install, or there is none) removes the new folder', async () => {
    const before = world(body, { publishFails: { match: /current$/u, error: eio } });
    expect(await install(before)).toEqual({ installed: false, sentence: eio.message });
    expectUntouched(before);
    const fresh = world(body, { existing: false, publishFails: { match: /current$/u, error: eio } });
    expect(await install(fresh)).toEqual({ installed: false, sentence: eio.message });
    expect([...fresh.files.keys()]).toEqual([]);
  });

  test('a pointer that cannot be read after a SUCCESSFUL publish removes nothing', async () => {
    const w = world(body, { extraFolders: ['runtime-bbbbbbbbbbbbbbbb'] });
    const original = w.kernel.roots.root('downloads').readText;
    let published = false;
    const root = w.kernel.roots.root('downloads') as unknown as {
      publish: (...a: unknown[]) => Promise<unknown>;
      readText: unknown;
    };
    const publish = root.publish.bind(root);
    root.publish = async (path, ...rest) => {
      const result = await publish(path, ...rest);
      if (String(path).endsWith('/current')) published = true;
      return result;
    };
    root.readText = async (path: string) => {
      if (published && path.endsWith('/current')) throw new Error('EIO');
      return await original(path as never, 64);
    };
    expect((await install(w)).installed).toBe(true);
    // Nothing could be proven safe to remove, so the previous install and the leftover are still there.
    expect(w.files.has(OLD_NODE)).toBe(true);
    expect(w.files.has('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/file')).toBe(true);
  });
});

describe('two installs on the same root (review round 2, finding 2)', () => {
  /** Lets `promise` finish if it can within `turns` turns of the event loop (queued work runs; no clock). */
  const settle = async (promise: Promise<unknown>, turns: number) =>
    await Promise.race([
      promise,
      (async () => {
        for (let at = 0; at < turns; at += 1) await new Promise<void>(resolve => setImmediate(resolve));
      })(),
    ]);

  test('B publishes and sweeps while A is paused at its sweep: nothing of the one in use is removed, and both report honestly', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    let reached = () => {};
    const atSweep = new Promise<void>(resolve => (reached = resolve));
    const w = world(body, {
      onList: async call => {
        if (call !== 1) return;
        reached();
        await gate;
      },
    });
    const a = install(w);
    await atSweep;
    const b = install(w);
    // Serialised, B cannot finish until A is released; unserialised, it finishes (publish and sweep) right now.
    await settle(b, 200);
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(first.installed).toBe(true);
    expect(second.installed).toBe(true);
    // The pointer names a runtime that is really there, and it is the later install's.
    const found = await installedPaths(w.kernel);
    expect(found.node).toBeDefined();
    expect(found.entry).toBeDefined();
    expect(second.installed && found).toEqual({
      node: second.installed ? second.node : '',
      entry: second.installed ? second.entry : '',
    });
    // Exactly one runtime folder is left, and no scratch.
    expect(new Set([...w.files.keys()].map(path => path.split('/')[3]).filter(name => name !== 'current')).size).toBe(
      1,
    );
    expect([...w.files.keys()].some(path => path.includes('/work-'))).toBe(false);
  });

  test('the second install does not start until the first has finished, and a failure of the first does not wedge it', async () => {
    const events: string[] = [];
    const first = world(new TextEncoder().encode('not the release'), {});
    const second = world(body);
    // Same root key (/downloads/dsh) in both worlds: they take turns.
    const originalFirst = first.kernel.fetch.request;
    first.kernel.fetch.request = async (url: string) => {
      events.push('first:start');
      await new Promise(resolve => setImmediate(resolve));
      events.push('first:end');
      return await originalFirst(url);
    };
    const originalSecond = second.kernel.fetch.request;
    second.kernel.fetch.request = async (url: string) => {
      events.push('second:start');
      return await originalSecond(url);
    };
    const [a, b] = await Promise.all([install(first), install(second)]);
    expect(a.installed).toBe(false);
    expect(b.installed).toBe(true);
    expect(events).toEqual(['first:start', 'first:end', 'second:start']);
  });

  test('an install that throws outright reaches only its own caller, and the next install still runs', async () => {
    const broken = world(body);
    const root = broken.kernel.roots.root;
    let calls = 0;
    broken.kernel.roots.root = (name: Parameters<typeof root>[0]) => {
      calls += 1;
      // The first call places the lock; the second is the install's own.
      if (calls === 2) throw new Error('the root is gone');
      return root(name);
    };
    const failed = install(broken);
    const next = install(world(body));
    await expect(failed).rejects.toThrow('the root is gone');
    expect((await next).installed).toBe(true);
  });

  test('a sweep never removes the folder the pointer names, even when another process changed it after the listing', async () => {
    const w = world(body, {
      extraFolders: ['runtime-bbbbbbbbbbbbbbbb'],
      onList: () => {
        // Another publisher takes over while this one is about to sweep.
        w.files.set('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/bin/node', new TextEncoder().encode('theirs'));
        w.files.set(`/downloads/${CURRENT_PATH}`, new TextEncoder().encode('runtime-bbbbbbbbbbbbbbbb\n'));
      },
    });
    expect((await install(w)).installed).toBe(true);
    expect(text(w.files.get(`/downloads/${CURRENT_PATH}`))).toBe('runtime-bbbbbbbbbbbbbbbb\n');
    expect(w.files.has('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/bin/node')).toBe(true);
    expect(w.files.has('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/file')).toBe(true);
  });

  test('a root whose dsh folder cannot be placed still installs one at a time, and nothing is swept', async () => {
    const w = world(body, { unplaceable: /^dsh$/u, extraFolders: ['runtime-bbbbbbbbbbbbbbbb'] });
    expect((await install(w)).installed).toBe(true);
    expect(w.files.has('/downloads/dsh/runtime-bbbbbbbbbbbbbbbb/file')).toBe(true);
  });
});

describe('finding the install this plugin made', () => {
  test('only the folder dsh/current names, and only its files that are really there', async () => {
    const w = world(body);
    expect(await installedPaths(w.kernel)).toEqual({ node: OLD_NODE, entry: OLD_ENTRY });
    w.files.delete(OLD_ENTRY);
    expect(await installedPaths(w.kernel)).toEqual({ node: OLD_NODE });
    w.files.delete(OLD_NODE);
    expect(await installedPaths(w.kernel)).toEqual({});
  });

  test('no pointer, a pointer that is not an install folder name, or one that cannot be placed finds nothing', async () => {
    expect(await installedPaths(world(body, { existing: false }).kernel)).toEqual({});
    const hostile = world(body);
    hostile.files.set(`/downloads/${CURRENT_PATH}`, new TextEncoder().encode('../../etc\n'));
    expect(await installedPaths(hostile.kernel)).toEqual({});
    expect(await installedPaths(world(body, { unplaceable: /^dsh\/current$/u }).kernel)).toEqual({});
    expect(await installedPaths(world(body, { unplaceable: /\/bin\/node$/u }).kernel)).toMatchObject({
      entry: OLD_ENTRY,
    });
  });
});

describe('which install folder a program runs from', () => {
  test("the folder of this plugin, by either program; nothing for the person's own", () => {
    expect(runtimeFolderOf([OLD_NODE, OLD_ENTRY])).toBe(OLD);
    expect(runtimeFolderOf(['/usr/bin/node', OLD_ENTRY])).toBe(OLD);
    expect(runtimeFolderOf(['/usr/bin/node', '/opt/dsh/lib/bin.js'])).toBeUndefined();
    expect(runtimeFolderOf([`/opt/${OLD}/bin/node`, '/opt/dsh/runtime-short/bin.js'])).toBeUndefined();
  });
});

describe('the pinned Node releases', () => {
  test('each machine maps to one release, and a machine with none maps to nothing', () => {
    const cases: [string, string | undefined][] = [
      ['Linux x86_64', 'linux-x64'],
      ['Linux aarch64', 'linux-arm64'],
      ['Linux arm64', 'linux-arm64'],
      ['Darwin x86_64', 'darwin-x64'],
      ['Darwin arm64', 'darwin-arm64'],
      ['Linux riscv64', undefined],
      ['FreeBSD amd64', undefined],
      ['', undefined],
    ];
    for (const [uname, target] of cases) expect(nodeReleaseFor(`${uname}\n`)?.target).toBe(target);
  });

  test('every pin names nodejs.org, the version, a size and a 64-hex SHA-256, and no target repeats', () => {
    expect(new Set(NODE_RELEASES.map(release => release.target)).size).toBe(NODE_RELEASES.length);
    for (const release of NODE_RELEASES) {
      expect(release.url).toBe(`https://nodejs.org/dist/v24.23.0/node-v24.23.0-${release.target}.tar.gz`);
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(50_000_000);
      expect(nodeMembers(release)).toEqual([
        `node-v24.23.0-${release.target}/bin/node`,
        `node-v24.23.0-${release.target}/lib/node_modules/npm`,
      ]);
    }
  });
});

describe('the committed lockfile (the provenance of every byte of dsh)', () => {
  const lock = JSON.parse(PRODUCTION_RUNTIME.lock) as {
    lockfileVersion: number;
    packages: Record<
      string,
      { version?: string; resolved?: string; integrity?: string; dependencies?: Record<string, string> }
    >;
  };
  const manifest = JSON.parse(PRODUCTION_RUNTIME.packageJson) as { dependencies: Record<string, string> };

  test('it pins exactly the dsh release this plugin is built for, and the package.json that names it agrees', () => {
    expect(manifest.dependencies).toEqual({ '@deepseek-ai/dsh': DSH_VERSION });
    expect(lock.packages['']?.dependencies).toEqual({ '@deepseek-ai/dsh': DSH_VERSION });
    expect(lock.packages['node_modules/@deepseek-ai/dsh']?.version).toBe(DSH_VERSION);
    expect(lock.lockfileVersion).toBe(3);
    expect(PRODUCTION_RUNTIME.registry).toBe('https://registry.npmjs.org/');
  });

  test('every package — dsh and the whole tree it loads — carries a sha512 integrity and a registry.npmjs.org address', () => {
    const entries = Object.entries(lock.packages).filter(([name]) => name !== '');
    expect(entries.length).toBeGreaterThan(100);
    const bad = entries.filter(
      ([, entry]) =>
        !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(entry.integrity ?? '') ||
        !(entry.resolved ?? '').startsWith('https://registry.npmjs.org/'),
    );
    expect(bad.map(([name]) => name)).toEqual([]);
  });
});
