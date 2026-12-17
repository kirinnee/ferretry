/**
 * Plugin Host's adapters against REAL collaborators: real folders through the kernel's own fenced roots, real `Bun.build`,
 * and a spawn port that fails the ways a real one can. The happy path of all of them together, with real `bun` processes,
 * is `real-host.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnPort, SpawnResult, StatePort } from '@ferretry/kernel/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { PLUGIN_APPROVED } from '../../contract/index.ts';
import { StateApprovalRecord } from '../../daemon/adapters/approval-record.ts';
import { RootApprovedCopies } from '../../daemon/adapters/approved-copies.ts';
import { BunClientBundler } from '../../daemon/adapters/bun-bundler.ts';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { IdentityListSigner } from '../../daemon/adapters/list-signer.ts';
import { BunManifestEvaluator } from '../../daemon/adapters/manifest-evaluator.ts';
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
    await copies.prune('standup', 'b'.repeat(64));
    expect(await copies.read('standup', 'a'.repeat(64))).toBeUndefined();
    expect(await copies.read('standup', 'b'.repeat(64))).toBeDefined();
    await copies.prune('standup');
    expect(await copies.read('standup', 'b'.repeat(64))).toBeUndefined();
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
    expect(first.evaluate.endsWith('runtime/eval-manifest.mjs')).toBe(true);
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
      return result;
    },
  } as unknown as SpawnPort;
  return { port, asked };
}
const ran = (stdout: string, exitCode: number | null = 0, signal: string | null = null): SpawnResult =>
  ({ stdout, stderr: '', exitCode, signal }) as unknown as SpawnResult;

describe('the manifest reader', () => {
  const evaluator = async (result: SpawnResult | Error) => {
    const { root } = await diskRoot(await temp());
    const spawn = spawnWith(result);
    return { evaluator: new BunManifestEvaluator(spawn.port, new RuntimePrograms(root)), asked: spawn.asked };
  };
  const SOURCE = "import { definePlugin } from '@ferretry/kernel/manifest';\nexport default definePlugin({ id: 'x' });";

  test('refuses what is not data BEFORE any process starts', async () => {
    const { evaluator: reader, asked } = await evaluator(ran('{}'));
    const answer = await reader.evaluate('export default definePlugin({ id: process.env.HOME });');
    expect(answer.ok).toBe(false);
    expect(asked).toEqual([]);
  });

  test('hands one expression to a sealed, time-limited bun child and reads its JSON answer', async () => {
    const { evaluator: reader, asked } = await evaluator(ran('{"ok":true,"manifest":{"id":"x"}}\n'));
    expect(await reader.evaluate(SOURCE)).toEqual({ ok: true, manifest: { id: 'x' } });
    expect(asked[0]).toMatchObject({
      program: 'bun',
      args: ['--no-install', 'run', expect.stringContaining('eval-manifest.mjs')],
      options: { sealed: true },
    });
  });

  test('says why when the child refused, ended badly, was killed, answered nonsense or could not start', async () => {
    expect(await (await evaluator(ran('{"ok":false,"error":"not a plugin"}'))).evaluator.evaluate(SOURCE)).toEqual({
      ok: false,
      error: 'not a plugin',
    });
    expect(await (await evaluator(ran('', 3))).evaluator.evaluate(SOURCE)).toEqual({
      ok: false,
      error: 'the manifest reader ended with exit 3',
    });
    expect(await (await evaluator(ran('', null, 'SIGTERM'))).evaluator.evaluate(SOURCE)).toEqual({
      ok: false,
      error: 'the manifest reader ended with SIGTERM',
    });
    expect(await (await evaluator(ran('', null, null))).evaluator.evaluate(SOURCE)).toEqual({
      ok: false,
      error: 'the manifest reader ended with a signal',
    });
    expect(await (await evaluator(ran('not json'))).evaluator.evaluate(SOURCE)).toEqual({
      ok: false,
      error: 'the manifest reader gave an answer that is not JSON',
    });
    const missing = await (await evaluator(new Error('Executable not found in $PATH: "bun"'))).evaluator.evaluate(
      SOURCE,
    );
    expect(missing.ok === false && missing.error).toContain('is `bun` installed and on the daemon');
    const odd = await (await evaluator('boom' as never)).evaluator.evaluate(SOURCE);
    expect(odd.ok).toBe(false);
  });
});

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
      start: (program: string, args: readonly string[], options: unknown) => (
        started.push({ program, args, options }), child.handle
      ),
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

describe('the client bundler', () => {
  test('builds app/index.ts into one browser file, and says why when it cannot', async () => {
    const parent = await temp();
    const good = join(parent, 'good');
    await mkdir(join(good, 'app'), { recursive: true });
    await writeFile(
      join(good, 'app/index.ts'),
      "import { word } from './word.ts';\nexport default function mount(element: HTMLElement): void { element.textContent = word; }\n",
    );
    await writeFile(join(good, 'app/word.ts'), "export const word = 'hello from the bundle';\n");
    const built = await new BunClientBundler().build(good);
    expect(built.ok && new TextDecoder().decode(built.bytes)).toContain('hello from the bundle');

    const bad = join(parent, 'bad');
    await mkdir(join(bad, 'app'), { recursive: true });
    await writeFile(
      join(bad, 'app/index.ts'),
      "import 'a-package-that-is-not-installed-anywhere';\nexport default 1;\n",
    );
    const failed = await new BunClientBundler().build(bad);
    expect(failed.ok).toBe(false);
    expect(failed.ok === false && failed.error.length).toBeGreaterThan(0);

    const none = await new BunClientBundler().build(join(parent, 'none'));
    expect(none.ok).toBe(false);
  });
});

describe('the list signer and the hash', () => {
  test('asks the kernel for a plugin-list signature and passes the key and signature on', async () => {
    const asked: unknown[] = [];
    const signer = {
      signCatalog: async (request: unknown) => (
        asked.push(request), { daemonId: 'd', publicKey: 'pk', signature: 'sig' }
      ),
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
