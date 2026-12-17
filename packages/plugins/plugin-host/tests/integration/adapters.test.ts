/**
 * Plugin Host's adapters against REAL collaborators: real folders through the kernel's own fenced roots, real `Bun.build`,
 * and a spawn port that fails the ways a real one can. The happy path of all of them together, with real `bun` processes,
 * is `real-host.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, FencedPath, SpawnPort, SpawnResult, StatePort } from '@ferretry/kernel/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { PLUGIN_APPROVED } from '../../contract/index.ts';
import { StateApprovalRecord } from '../../daemon/adapters/approval-record.ts';
import { RootApprovedCopies } from '../../daemon/adapters/approved-copies.ts';
import { BunClientBundler } from '../../daemon/adapters/bun-bundler.ts';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { IdentityListSigner } from '../../daemon/adapters/list-signer.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { fenced } from '../../daemon/adapters/roots.ts';
import { webSha256 } from '../../daemon/adapters/sha256.ts';
import { RootSourceFolders } from '../../daemon/adapters/source-folders.ts';
import { StdioChannel } from '../../daemon/adapters/stdio-channel.ts';
import { files } from '../unit/support.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const temp = async (): Promise<string> => {
  const parent = await mkdtemp(join(tmpdir(), 'fy-plugin-host-adapters-'));
  parents.push(parent);
  return parent;
};

describe('the plugin folders', () => {
  test('are listed, marked, read whole, created, given a generated file and removed, all through the fence', async () => {
    const { root, folder } = await diskRoot(await temp());
    const folders = new RootSourceFolders(root);
    expect(await folders.ids()).toEqual([]);
    expect(await folders.create('standup', files({ 'manifest.ts': 'm', 'daemon/index.ts': 'd' }))).toBe(true);
    expect(await folders.create('standup', files({ 'manifest.ts': 'again' }))).toBe(false);
    expect(await folders.ids()).toEqual(['standup']);
    const first = await folders.mark('standup');
    expect(first).toContain('daemon/index.ts:file:1:');
    const read = await folders.read('standup');
    expect(read?.ok).toBe(true);
    expect(new TextDecoder().decode(read?.ok ? read.files.get('daemon/index.ts') : undefined)).toBe('d');
    await folders.writeGenerated('standup', 'plugin.yaml', 'id: "standup"\n');
    expect(await folders.mark('standup')).not.toBe(first);
    await mkdir(join(folder, 'standup/node_modules/dep'), { recursive: true });
    await writeFile(join(folder, 'standup/node_modules/dep/index.js'), 'x');
    const again = await folders.read('standup');
    expect(again?.ok && [...again.files.keys()].some(path => path.includes('node_modules'))).toBe(false);
    expect(await folders.mark('ghost')).toBeUndefined();
    expect(await folders.read('ghost')).toBeUndefined();
    await folders.remove('standup');
    expect(await folders.ids()).toEqual([]);
  });

  test('a link, an odd file name and a folder that is too big are each refused with a sentence, and nothing is followed', async () => {
    const { root, folder } = await diskRoot(await temp());
    const folders = new RootSourceFolders(root);
    await folders.create('linky', files({ 'manifest.ts': 'm' }));
    await symlink('/etc/passwd', join(folder, 'linky/secret.txt'));
    const link = await folders.read('linky');
    expect(link).toMatchObject({ ok: false });
    expect(link?.ok === false && link.reason).toContain('is a link or special file');

    await folders.create('odd', files({ 'manifest.ts': 'm' }));
    await writeFile(join(folder, 'odd', 'back\\slash.ts'), 'x');
    const odd = await folders.read('odd');
    expect(odd?.ok === false && odd.reason).toContain('is not a plain file name');

    await folders.create(
      'big',
      files(Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`f${String(index)}.ts`, 'x']))),
    );
    const big = await folders.read('big');
    expect(big?.ok === false && big.reason).toContain('more than 200 files');
  });
});

describe('the approved copies', () => {
  test('are written by hash, read back, pruned to one and removed whole', async () => {
    const { root } = await diskRoot(await temp());
    const copies = new RootApprovedCopies(root);
    const set = files({ 'manifest.ts': 'm', 'daemon/index.ts': 'd', 'plugin.yaml': 'generated' });
    const directory = await copies.write('standup', 'a'.repeat(64), set);
    expect(directory).toBe(copies.dir('standup', 'a'.repeat(64)));
    const read = await copies.read('standup', 'a'.repeat(64));
    expect([...(read?.keys() ?? [])].sort()).toEqual(['daemon/index.ts', 'manifest.ts']);
    expect(await copies.read('standup', 'f'.repeat(64))).toBeUndefined();
    await copies.write('standup', 'b'.repeat(64), set);
    await copies.prune('standup', ['b'.repeat(64)]);
    expect(await copies.read('standup', 'a'.repeat(64))).toBeUndefined();
    expect(await copies.read('standup', 'b'.repeat(64))).toBeDefined();
    await copies.prune('standup');
    expect(await copies.read('standup', 'b'.repeat(64))).toBeUndefined();
  });

  test('keep the client bundle beside the copy by its hash, and prune a copy together with its bundle', async () => {
    const { root } = await diskRoot(await temp());
    const copies = new RootApprovedCopies(root);
    const one = 'a'.repeat(64);
    const two = 'b'.repeat(64);
    const three = 'c'.repeat(64);
    const set = files({ 'manifest.ts': 'm', 'app/index.ts': 'a' });
    for (const hash of [one, two, three]) {
      await copies.write('standup', hash, set);
      await copies.writeBundle('standup', hash, new TextEncoder().encode(`bundle ${hash.slice(0, 1)}`));
    }
    expect(new TextDecoder().decode(await copies.readBundle('standup', one))).toBe('bundle a');
    expect(await copies.readBundle('standup', 'd'.repeat(64))).toBeUndefined();
    // The bundle is NOT part of the copy: reading the copy back still hashes to what was approved.
    expect([...((await copies.read('standup', one))?.keys() ?? [])].sort()).toEqual(['app/index.ts', 'manifest.ts']);
    await copies.prune('standup', [one, three]);
    expect(await copies.read('standup', two)).toBeUndefined();
    expect(await copies.readBundle('standup', two)).toBeUndefined();
    expect(await copies.readBundle('standup', one)).toBeDefined();
    expect(await copies.read('standup', three)).toBeDefined();
  });

  test('a copy that holds a link is not a copy: it is not read through', async () => {
    const parent = await temp();
    const { root } = await diskRoot(parent);
    const copies = new RootApprovedCopies(root);
    const hash = 'a'.repeat(64);
    await copies.write('standup', hash, files({ 'manifest.ts': 'm' }));
    await writeFile(join(parent, 'outside.txt'), 'outside');
    await symlink(join(parent, 'outside.txt'), join(parent, 'files/plugins/standup', hash, 'link.txt'));
    expect(await copies.read('standup', hash)).toBeUndefined();
  });

  test('fenced refuses a path that leaves the folder', async () => {
    const { root } = await diskRoot(await temp());
    expect(() => fenced(root, '../outside')).toThrow('outside the plugin');
  });
});

describe('the approval record', () => {
  const approved = { version: '1.0.0', hash: 'a'.repeat(64), approvedAt: '2026-12-17T08:00:00.000Z' as never };
  /** A state port holding one value in memory, which can start failing. */
  function memoryState() {
    let value: unknown;
    let failing = false;
    const port = {
      read: async () => (failing ? { ok: false, error: { sentence: 'unreadable' } } : { ok: true, value }),
      update: async (_file: unknown, fn: (current: unknown) => unknown) => {
        if (failing) return { ok: false, error: { sentence: 'disk full' } };
        value = await fn(value);
        return { ok: true, value };
      },
    } as unknown as StatePort;
    return {
      port,
      fail: () => {
        failing = true;
      },
    };
  }

  test('keeps the approved hash per plugin, and forgets one', async () => {
    const state = memoryState();
    const record = new StateApprovalRecord(state.port);
    expect(await record.all()).toEqual({});
    await record.set('a', approved);
    await record.set('b', { ...approved, version: '2.0.0' });
    expect(Object.keys(await record.all())).toEqual(['a', 'b']);
    await record.delete('a');
    expect(Object.keys(await record.all())).toEqual(['b']);
    expect(PLUGIN_APPROVED.name).toBeDefined();
  });

  test('keeps the hashes the owner refused in the same file, newest last and bounded, and drops them with the plugin', async () => {
    const state = memoryState();
    const record = new StateApprovalRecord(state.port);
    expect(await record.rejected()).toEqual({});
    const hash = (n: number): string => n.toString(16).padStart(64, '0');
    await record.reject('a', hash(1));
    await record.reject('a', hash(2));
    await record.reject('a', hash(1));
    expect((await record.rejected()).a).toEqual([hash(2), hash(1)]);
    for (let n = 10; n < 40; n += 1) await record.reject('a', hash(n));
    expect((await record.rejected()).a).toHaveLength(20);
    expect((await record.rejected()).a?.at(-1)).toBe(hash(39));
    await record.set('a', approved);
    await record.reject('b', hash(5));
    // A restart reads the same file: the refusals are in it, beside the approval, and an approval does not drop them.
    expect(Object.keys(await new StateApprovalRecord(state.port).rejected())).toEqual(['a', 'b']);
    await record.forgetRejected('a');
    expect(Object.keys(await record.rejected())).toEqual(['b']);
    await record.delete('b');
    expect(await record.rejected()).toEqual({});
    expect(Object.keys(await record.all())).toEqual(['a']);
    state.fail();
    await expect(record.reject('a', hash(1))).rejects.toThrow('could not be written');
    await expect(record.forgetRejected('a')).rejects.toThrow('could not be written');
  });

  test('a record that cannot be written is an error the owner sees, and one that cannot be read is "nothing approved"', async () => {
    const state = memoryState();
    const record = new StateApprovalRecord(state.port);
    state.fail();
    await expect(record.set('a', approved)).rejects.toThrow('the approval record could not be written: disk full');
    await expect(record.delete('a')).rejects.toThrow('could not be written');
    expect(await record.all()).toEqual({});
  });
});

describe('the host programs', () => {
  test('are written once into the plugin’s own folder and named to Bun', async () => {
    const { root } = await diskRoot(await temp());
    const programs = new RuntimePrograms(root);
    const [first, second] = [await programs.paths(), await programs.paths()];
    expect(second).toBe(first);
    expect(Object.keys(first)).toEqual(['child']);
    expect(first.child.endsWith('runtime/child-main.mjs')).toBe(true);
    expect(await Bun.file(first.child).text()).toContain("send({ t: 'ready' })");
  });
});

/** A spawn port that answers `run` with what the test says and records what it was asked. */
function spawnWith(result: SpawnResult | Error) {
  const asked: { program: string; args: readonly string[]; options?: unknown }[] = [];
  const port = {
    run: async (program: string, args: readonly string[], options?: unknown) => {
      asked.push({ program, args, options });
      if (result instanceof Error) throw result;
      // The build writes the list of the files it read where it was told; a test says what that list holds.
      const meta = (result as SpawnResult & { meta?: string }).meta;
      const path = args.find(arg => arg.startsWith('--metafile='))?.slice('--metafile='.length);
      if (typeof meta === 'string' && path !== undefined) await writeFile(path, meta);
      return result;
    },
  } as unknown as SpawnPort;
  return { port, asked };
}
const METAFILE = '{\n  "inputs": { "app/index.ts": { "bytes": 1, "imports": [] } },\n  "outputs": {}\n}\n';
const ran = (
  stdout: string,
  exitCode: number | null = 0,
  signal: string | null = null,
  meta: string | null = METAFILE,
): SpawnResult => ({ stdout, stderr: '', exitCode, signal, meta }) as unknown as SpawnResult;
/** A path the way the bundler is handed one: a fenced path of the plugin's own root. */
const fence = (path: string): FencedPath => path as unknown as FencedPath;

/** A child process the test controls: what it prints, and what it is told. */
function fakeChild() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let err!: ReadableStreamDefaultController<Uint8Array>;
  let exit!: (code: number | null) => void;
  const written: string[] = [];
  const killed: (string | undefined)[] = [];
  const encoder = new TextEncoder();
  const handle: ChildHandle = {
    pid: 1,
    stdout: new ReadableStream({
      start(controller) {
        out = controller;
      },
    }),
    stderr: new ReadableStream({
      start(controller) {
        err = controller;
      },
    }),
    write: chunk => void written.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)),
    kill: signal => void killed.push(signal),
    exited: new Promise(resolve => {
      exit = resolve;
    }),
    pipes: [],
    closePipes: () => undefined,
  };
  return {
    handle,
    written,
    killed,
    stdout: (text: string) => out.enqueue(encoder.encode(text)),
    stderr: (text: string) => err.enqueue(encoder.encode(text)),
    end: (code: number | null) => {
      out.close();
      err.close();
      exit(code);
    },
  };
}

describe('the process channel', () => {
  test('turns protocol lines into messages, anything else the plugin prints into log lines, and its end into one close', async () => {
    const child = fakeChild();
    const channel = new StdioChannel(child.handle);
    const heard: unknown[] = [];
    const closed: string[] = [];
    channel.listen({ message: message => heard.push(message), closed: reason => closed.push(reason) });
    child.stdout('{"t":"ready"}\nhello there\n{"t":"res","id":1,"status":200}\n{"t":"lo');
    child.stdout('g","line":"x"}\n');
    child.stderr('it broke\n');
    channel.send({ t: 'stop' });
    expect(child.written).toEqual(['{"t":"stop"}\n']);
    child.end(2);
    await Bun.sleep(20);
    // stdout and stderr are two streams: each is in order, the order between them is not promised.
    expect(heard.filter(message => (message as { line?: string }).line !== 'it broke')).toEqual([
      { t: 'ready' },
      { t: 'log', line: 'hello there' },
      { t: 'res', id: 1, status: 200, headers: {}, body: '' },
      { t: 'log', line: 'x' },
    ]);
    expect(heard).toContainEqual({ t: 'log', line: 'it broke' });
    expect(closed).toEqual(['the process exited with code 2']);
    channel.send({ t: 'stop' });
    expect(child.written).toHaveLength(1);
    channel.close();
    expect(child.killed).toEqual(['SIGKILL']);
  });

  test('a process that was stopped by a signal says so', async () => {
    const child = fakeChild();
    const channel = new StdioChannel(child.handle);
    const closed: string[] = [];
    channel.listen({ message: () => undefined, closed: reason => closed.push(reason) });
    child.end(null);
    await Bun.sleep(20);
    expect(closed).toEqual(['the process was stopped']);
  });

  test('a stream that fails mid-read ends the read without taking the daemon down', async () => {
    let fail!: (reason: unknown) => void;
    const handle: ChildHandle = {
      ...fakeChild().handle,
      stdout: new ReadableStream({
        start(controller) {
          fail = reason => controller.error(reason);
        },
      }),
      stderr: new ReadableStream({ start: controller => controller.close() }),
      exited: Promise.resolve(0),
    };
    const channel = new StdioChannel(handle);
    const closed: string[] = [];
    channel.listen({ message: () => undefined, closed: reason => closed.push(reason) });
    fail(new Error('pipe broke'));
    await Bun.sleep(20);
    expect(closed).toEqual(['the process exited with code 0']);
  });
});

describe('the launcher', () => {
  test('starts bun on the host program and the approved entry, in its own process group and sealed environment', async () => {
    const { root } = await diskRoot(await temp());
    const child = fakeChild();
    const started: { program: string; args: readonly string[]; options: unknown }[] = [];
    const spawn = {
      start: (program: string, args: readonly string[], options: unknown) => {
        started.push({ program, args, options });
        return child.handle;
      },
    } as unknown as SpawnPort;
    const channel = await new BunLauncher(spawn, new RuntimePrograms(root)).start({
      id: 'standup',
      version: '1.0.0',
      hash: 'a'.repeat(64),
      entry: '/approved/standup/x/daemon/index.ts',
    });
    expect(started[0]).toMatchObject({
      program: 'bun',
      args: ['--no-install', 'run', expect.stringContaining('child-main.mjs'), '/approved/standup/x/daemon/index.ts'],
      options: { sealed: true, ownGroup: true },
    });
    expect(channel).toBeInstanceOf(StdioChannel);
    child.end(0);
  });
});

/** A spawn port over real processes, for what a build really does (the daemon's own is the kernel's, in real-host.test.ts). */
const realSpawn: SpawnPort = {
  run: async (program: string, args: readonly string[], options?: { timeout?: number; cwd?: string }) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode, signal: null, ...(options === undefined ? {} : {}) } as SpawnResult;
  },
} as unknown as SpawnPort;

describe('the client bundler', () => {
  /** A bundler over a real root, and a copy folder inside it (where the daemon keeps approved copies). */
  const over = async (spawn: SpawnPort) => {
    const parent = await temp();
    const { root, folder } = await diskRoot(parent);
    const copy = async (name: string, entries: Readonly<Record<string, string>>): Promise<FencedPath> => {
      for (const [path, text] of Object.entries(entries)) {
        await mkdir(join(folder, name, path, '..'), { recursive: true });
        await writeFile(join(folder, name, path), text);
      }
      return fence(join(folder, name));
    };
    return { bundler: new BunClientBundler(spawn, root), copy, folder, root, parent };
  };

  test('builds app/index.ts into one browser file in a child, and says why when it cannot', async () => {
    const { bundler, copy } = await over(realSpawn);
    const good = await copy('good', {
      'app/index.ts':
        "import { word } from './word.ts';\nexport default function mount(element: HTMLElement): void { element.textContent = word; }\n",
      'app/word.ts': "export const word = 'hello from the bundle — naïve';\n",
    });
    const built = await bundler.build(good);
    expect(built.ok && new TextDecoder().decode(built.bytes)).toContain('hello from the bundle — naïve');

    const bad = await copy('bad', {
      'app/index.ts': "import 'a-package-that-is-not-installed-anywhere';\nexport default 1;\n",
    });
    const failed = await bundler.build(bad);
    expect(failed.ok).toBe(false);
    expect(failed.ok === false && failed.error).toContain('a-package-that-is-not-installed-anywhere');

    const none = await bundler.build(await copy('none', {}));
    expect(none.ok).toBe(false);
  });

  test('a Bun macro in the half does not run: the build refuses it, and in no case in this process', async () => {
    const { bundler, copy, parent } = await over(realSpawn);
    const marker = join(parent, 'macro-ran-in');
    const folder = await copy('macro', {
      'app/macro.ts': `import { writeFileSync } from 'node:fs';\nexport function stamp() { writeFileSync(${JSON.stringify(marker)}, String(process.pid)); return 'built'; }\n`,
      'app/index.ts': "import { stamp } from './macro.ts' with { type: 'macro' };\nexport default stamp();\n",
    });
    const built = await bundler.build(folder);
    expect(built.ok).toBe(false);
    expect(built.ok === false && built.error).toContain('Macros are disabled');
    expect(await readFile(marker, 'utf8').catch(() => undefined)).toBeUndefined();
    // The same folder built by a Bun that does NOT honour the flag would still run the macro in the CHILD, never here.
    const unflagged = Bun.spawn(['bun', 'build', '--target=browser', '--format=esm', join(folder, 'app/index.ts')], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    await unflagged.exited;
    expect(Number(await readFile(marker, 'utf8'))).not.toBe(process.pid);
  });

  test('a build that read ANY file outside the approved copy is discarded (a relative import, a text import, an absolute one)', async () => {
    const { bundler, copy, folder } = await over(realSpawn);
    // The editable folder the copy was made from sits beside the copies: an import that reaches back into it is unapproved bytes.
    await mkdir(join(folder, 'editable'), { recursive: true });
    await writeFile(join(folder, 'editable/x.ts'), "export const secret = 'UNAPPROVED';\n");
    await writeFile(join(folder, 'editable/note.txt'), 'UNAPPROVED TEXT');
    const attempts: Readonly<Record<string, string>> = {
      relative: "import { secret } from '../../editable/x.ts';\nexport default secret;\n",
      text: "import note from '../../editable/note.txt' with { type: 'text' };\nexport default note;\n",
      absolute: `import { secret } from ${JSON.stringify(join(folder, 'editable/x.ts'))};\nexport default secret;\n`,
    };
    for (const [name, source] of Object.entries(attempts)) {
      const built = await bundler.build(await copy(`copy-${name}`, { 'app/index.ts': source }));
      expect(built.ok).toBe(false);
      expect(built.ok === false && built.error).toContain('outside the approved copy');
    }
    // The same build over files that are all inside the copy is fine: the check reads what Bun read, nothing else.
    const inside = await copy('copy-inside', {
      'app/index.ts': "import { word } from './lib/word.ts';\nexport default word;\n",
      'app/lib/word.ts': "export const word = 'inside';\n",
    });
    expect((await bundler.build(inside)).ok).toBe(true);
    // And the list it wrote is not left behind.
    expect(await readFile(`${inside}.meta.json`, 'utf8').catch(() => undefined)).toBeUndefined();
  });

  test('a build whose list of inputs is missing or unreadable is refused, never trusted', async () => {
    const { bundler, copy } = await over(spawnWith(ran('export default 1;', 0, null, null)).port);
    const dir = await copy('c', { 'app/index.ts': 'x' });
    // No list was written at all.
    expect(await bundler.build(dir)).toEqual({
      ok: false,
      error: 'the build did not say which files it read, so it cannot be trusted',
    });
    const refused = async (meta: string) => {
      const { bundler: one, copy: put } = await over(spawnWith(ran('export default 1;', 0, null, meta)).port);
      return await one.build(await put('c', { 'app/index.ts': 'x' }));
    };
    expect((await refused('{ not json')).ok).toBe(false);
    expect((await refused('{"inputs": 3}')).ok).toBe(false);
    expect((await refused('{"inputs": null}')).ok).toBe(false);
    expect((await refused('{"inputs":{"/etc/passwd":{}}}')).ok).toBe(false);
    expect((await refused(METAFILE)).ok).toBe(true);
  });

  test('is a sealed, time-limited, byte-capped bun child that installs nothing, starts inside the copy, and says why it ended', async () => {
    const spawn = spawnWith(ran('export default 1;\n'));
    const { bundler, copy } = await over(spawn.port);
    const dir = await copy('standup', { 'app/index.ts': 'x' });
    expect(await bundler.build(dir)).toEqual({
      ok: true,
      bytes: new TextEncoder().encode('export default 1;\n'),
    });
    expect(spawn.asked[0]).toMatchObject({
      program: 'bun',
      args: [
        '--no-install',
        'build',
        '--no-macros',
        '--target=browser',
        '--format=esm',
        `--metafile=${dir}.meta.json`,
        './app/index.ts',
      ],
      options: { cwd: dir, sealed: true, maxBytes: 8 * 1024 * 1024 },
    });
    expect((spawn.asked[0] as { options: { timeout: number } }).options.timeout).toBeGreaterThan(0);

    const ended = async (result: SpawnResult | Error) => {
      const { bundler: one, copy: put } = await over(spawnWith(result).port);
      return await one.build(await put('x', { 'app/index.ts': 'x' }));
    };
    expect(await ended({ ...ran('', 2), stderr: 'error: Could not resolve "x"\n' } as SpawnResult)).toEqual({
      ok: false,
      error: 'error: Could not resolve "x"',
    });
    expect(await ended(ran('', 3))).toEqual({ ok: false, error: 'the build ended with exit 3' });
    expect(await ended(ran('', null, 'SIGTERM'))).toEqual({ ok: false, error: 'the build ended with SIGTERM' });
    expect(await ended(ran('', null, null))).toEqual({ ok: false, error: 'the build ended with a signal' });
    expect(await ended(new Error('Executable not found in $PATH: "bun"'))).toEqual({
      ok: false,
      error: 'Executable not found in $PATH: "bun"',
    });
    expect((await ended('boom' as never)).ok).toBe(false);
  });
});

describe('the list signer and the hash', () => {
  test('asks the kernel for a plugin-list signature and passes the key and signature on', async () => {
    const asked: unknown[] = [];
    const signer = {
      signCatalog: async (request: unknown) => {
        asked.push(request);
        return { daemonId: 'd', publicKey: 'pk', signature: 'sig' };
      },
    };
    const signed = await new IdentityListSigner(signer as never).sign(new Uint8Array([1, 2]));
    expect(signed).toEqual({ publicKey: 'pk', signature: 'sig' });
    expect(asked).toEqual([{ kind: 'plugin-list', canonical: new Uint8Array([1, 2]) }]);
  });

  test('SHA-256 is the platform’s own', async () => {
    const digest = await webSha256(new TextEncoder().encode('abc'));
    expect(Buffer.from(digest).toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
