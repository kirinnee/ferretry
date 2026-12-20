import type { Cancel } from '@ferretry/kernel/contract';
import type { Duration, Instant } from '@ferretry/std';
import { InstantSchema } from '@ferretry/std';
import type { ChannelListener, HostMessage, PluginChannel } from '../../daemon/lib/channel.ts';
import type { FileSet } from '../../daemon/lib/files.ts';
import { contentHash, toHex } from '../../daemon/lib/files.ts';
import type {
  ApprovalRecord,
  ApprovedCopies,
  Bundled,
  BuildOptions,
  BuiltHashes,
  Half,
  HalfBundler,
  FolderRead,
  ListSigner,
  OwnerAsks,
  SourceFolders,
} from '../../daemon/lib/ports.ts';
import type { LaunchSpec, Launcher } from '../../daemon/lib/supervisor.ts';
import type { ApprovedPlugin, RunningPlugin } from '../../contract/index.ts';
import type { FencedPath } from '@ferretry/kernel/contract';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
export const files = (entries: Readonly<Record<string, string>>): FileSet =>
  new Map(Object.entries(entries).map(([path, text]) => [path, encode(text)]));
export const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
export const hexOf = async (text: string): Promise<string> => toHex(await sha256(encode(text)));
export const hashOf = async (set: FileSet): Promise<string> => await contentHash(set, sha256);

const NOW = InstantSchema.parse('2026-12-17T08:00:00.000Z');

/** A clock the test drives: `after` fires only when `tick` passes its time. */
export class TestClock {
  #now = 1_000_000;
  readonly #timers = new Map<number, { at: number; fn: () => void }>();
  #next = 1;
  nowMs = (): number => this.#now;
  after = (delay: Duration, fn: () => void): Cancel => {
    const id = this.#next;
    this.#next += 1;
    this.#timers.set(id, { at: this.#now + delay, fn });
    return () => {
      this.#timers.delete(id);
    };
  };
  tick(ms: number): void {
    this.#now += ms;
    for (const [id, timer] of [...this.#timers]) {
      if (timer.at <= this.#now) {
        this.#timers.delete(id);
        timer.fn();
      }
    }
  }
  get pending(): number {
    return this.#timers.size;
  }
}

export const quietLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child() {
    return quietLog;
  },
};

/** A plugin process the test controls from the outside. */
export class FakeChannel implements PluginChannel {
  readonly sent: HostMessage[] = [];
  closedByHost = false;
  #listener: ChannelListener | undefined;
  readonly #requests: (() => void)[] = [];
  autoReady = true;
  autoStop = true;
  listen(listener: ChannelListener): void {
    this.#listener = listener;
    if (this.autoReady) queueMicrotask(() => listener.message({ t: 'ready' }));
  }
  send(message: HostMessage): void {
    this.sent.push(message);
    if (message.t === 'req') for (const resolve of this.#requests.splice(0)) resolve();
    if (message.t === 'stop' && this.autoStop) queueMicrotask(() => this.end('stopped'));
  }
  /** Wait for actual dispatch, including any durable-approval reads before the request reaches the child. */
  whenRequested(): Promise<void> {
    return this.sent.some(message => message.t === 'req')
      ? Promise.resolve()
      : new Promise(resolve => {
          this.#requests.push(resolve);
        });
  }
  close(): void {
    this.closedByHost = true;
    this.end('killed');
  }
  emit(message: Parameters<ChannelListener['message']>[0]): void {
    this.#listener?.message(message);
  }
  end(reason: string): void {
    this.#listener?.closed(reason);
  }
  answerNext(status = 200, body = ''): void {
    const request = [...this.sent].reverse().find(message => message.t === 'req');
    if (request?.t === 'req') this.emit({ t: 'res', id: request.id, status, headers: {}, body });
  }
}

export class FakeLauncher implements Launcher {
  readonly started: { spec: LaunchSpec; channel: FakeChannel }[] = [];
  /** Per start, in order: what the next process does. */
  readonly plan: ((channel: FakeChannel) => void)[] = [];
  failWith: string | undefined;
  async start(spec: LaunchSpec, authorize: () => Promise<Uint8Array>, current?: () => boolean): Promise<PluginChannel> {
    await authorize();
    if (current?.() === false) throw new Error('this plugin launch was superseded');
    if (this.failWith !== undefined) throw new Error(this.failWith);
    const channel = new FakeChannel();
    this.plan.shift()?.(channel);
    this.started.push({ spec, channel });
    return channel;
  }
}

export class MemoryFolders implements SourceFolders {
  readonly folders = new Map<string, FileSet>();
  readonly tooBig = new Map<string, string>();
  readonly generated = new Map<string, string>();
  removed: string[] = [];
  reads = 0;
  async ids(): Promise<readonly string[]> {
    return [...new Set([...this.folders.keys(), ...this.tooBig.keys()])].sort();
  }
  async mark(id: string): Promise<string | undefined> {
    const set = this.folders.get(id);
    if (set === undefined) return this.tooBig.has(id) ? `big:${this.tooBig.get(id)}` : undefined;
    return [...set].map(([path, bytes]) => `${path}:${new TextDecoder().decode(bytes)}`).join('\n');
  }
  async read(id: string): Promise<FolderRead | undefined> {
    this.reads += 1;
    if (this.tooBig.has(id)) return { ok: false, reason: this.tooBig.get(id) as string };
    const set = this.folders.get(id);
    return set === undefined ? undefined : { ok: true, files: new Map(set) };
  }
  async create(id: string, set: FileSet): Promise<boolean> {
    if (this.folders.has(id)) return false;
    this.folders.set(id, set);
    return true;
  }
  async writeGenerated(id: string, name: string, text: string): Promise<void> {
    this.generated.set(`${id}/${name}`, text);
  }
  async remove(id: string): Promise<void> {
    this.folders.delete(id);
    this.removed.push(id);
  }
  save(id: string, entries: Readonly<Record<string, string>>): void {
    this.folders.set(id, files(entries));
  }
}

export class MemoryCopies implements ApprovedCopies {
  readonly copies = new Map<string, FileSet>();
  pruned: string[] = [];
  readonly bundles = new Map<string, Uint8Array>();
  dir(id: string, hash: string): FencedPath {
    return `/approved/${id}/${hash}` as unknown as FencedPath;
  }
  /** The built daemon files, by `<id>/<hash>`; `bundles` holds the built client files. */
  readonly daemons = new Map<string, Uint8Array>();
  builtPath(id: string, hash: string, half: Half): FencedPath {
    return `/approved/${id}/${hash}.${half}.js` as unknown as FencedPath;
  }
  async writeBuilt(id: string, hash: string, half: Half, bytes: Uint8Array): Promise<void> {
    (half === 'client' ? this.bundles : this.daemons).set(`${id}/${hash}`, bytes);
  }
  async readBuilt(id: string, hash: string, half: Half): Promise<Uint8Array | undefined> {
    return (half === 'client' ? this.bundles : this.daemons).get(`${id}/${hash}`);
  }
  async write(id: string, hash: string, set: FileSet): Promise<FencedPath> {
    this.copies.set(`${id}/${hash}`, new Map([...set].filter(([path]) => path !== 'plugin.yaml')));
    return this.dir(id, hash);
  }
  async read(id: string, hash: string): Promise<FileSet | undefined> {
    return this.copies.get(`${id}/${hash}`);
  }
  async prune(id: string, keep?: readonly string[]): Promise<void> {
    this.pruned.push(`${id}:${keep?.join(',') ?? '*'}`);
    for (const map of [this.copies, this.bundles, this.daemons])
      for (const key of [...map.keys()])
        if (key.startsWith(`${id}/`) && keep?.some(hash => key === `${id}/${hash}`) !== true) map.delete(key);
  }
}

export class MemoryApprovals implements ApprovalRecord {
  record: Record<string, ApprovedPlugin> = {};
  rejections: Record<string, string[]> = {};
  async rejected(): Promise<Readonly<Record<string, readonly string[]>>> {
    return structuredClone(this.rejections);
  }
  async reject(id: string, hash: string): Promise<void> {
    this.rejections[id] = [...(this.rejections[id] ?? []).filter(known => known !== hash), hash];
  }
  async forgetRejected(id: string): Promise<void> {
    delete this.rejections[id];
  }
  async all(): Promise<Readonly<Record<string, ApprovedPlugin>>> {
    return { ...this.record };
  }
  async set(id: string, approved: Omit<ApprovedPlugin, 'running'>): Promise<void> {
    const running = this.record[id]?.running;
    this.record[id] = { ...approved, ...(running === undefined ? {} : { running }) };
  }
  async markBuilt(id: string, hash: string, built: BuiltHashes): Promise<void> {
    const known = this.record[id];
    if (known !== undefined && known.hash === hash) this.record[id] = { ...known, ...built };
  }
  async markRunning(id: string, running: RunningPlugin): Promise<void> {
    const known = this.record[id];
    if (known !== undefined) this.record[id] = { ...known, running };
  }
  async delete(id: string): Promise<void> {
    delete this.record[id];
    delete this.rejections[id];
  }
}

export class FakeBundler implements HalfBundler {
  /** The directory of every CLIENT build, in order. */
  builds: string[] = [];
  /** Every build, either half. */
  built: { directory: string; half: Half; options: BuildOptions | undefined }[] = [];
  /** What the client half builds to. */
  result: Bundled = { ok: true, bytes: encode('export default 1;') };
  /** What the daemon half builds to. */
  daemonResult: Bundled = { ok: true, bytes: encode('export default { routes: {} };') };
  async build(directory: FencedPath, half: Half, options?: BuildOptions): Promise<Bundled> {
    this.built.push({ directory, half, options });
    if (half === 'daemon') return this.daemonResult;
    this.builds.push(directory);
    return this.result;
  }
}

export class FakeAsks implements OwnerAsks {
  readonly raised: { input: Parameters<OwnerAsks['raise']>[0]; meta: Parameters<OwnerAsks['raise']>[1] }[] = [];
  readonly closed: { ref: string; reason: string }[] = [];
  failClose = false;
  failRaise = false;
  async raise(input: Parameters<OwnerAsks['raise']>[0], meta: Parameters<OwnerAsks['raise']>[1]) {
    if (this.failRaise) throw new Error('the agenda is not reachable');
    this.raised.push({ input, meta });
    return 'A7' as never;
  }
  async close(ref: string, input: { reason: string }): Promise<void> {
    if (this.failClose) throw new Error('closed already');
    this.closed.push({ ref, reason: input.reason });
  }
}

export class FakeSigner implements ListSigner {
  signed: Uint8Array[] = [];
  async sign(canonical: Uint8Array) {
    this.signed.push(canonical);
    return { publicKey: 'pk', signature: 'sig' };
  }
}

/** A valid `manifest.ts`: the SDK import and `export default definePlugin({ … })` over this manifest, written as data. */
export function manifestText(id: string, overrides: Readonly<Record<string, unknown>> = {}): string {
  const manifest = {
    id,
    title: 'Standup',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: ['command'],
    author: 'a person',
    describe: 'Says hello.',
    whatChanged: 'First version.',
    actions: { routes: [{ key: `GET /v1/${id}/hello`, method: 'GET', path: `/v1/${id}/hello` }] },
    ...overrides,
  };
  return `import { definePlugin } from '@ferretry/kernel/manifest';\nexport default definePlugin(${JSON.stringify(manifest, null, 2)});\n`;
}

export const fixedNow = (): Instant => NOW;

/** Removes a test's temporary folder, approved copies included: those are read-only folders, made writable first so they can go. */
export async function removeTree(directory: string): Promise<void> {
  const { rm } = await import('node:fs/promises');
  await Bun.spawn(['chmod', '-R', 'u+rwx', directory], { stdout: 'ignore', stderr: 'ignore' }).exited;
  await rm(directory, { recursive: true, force: true });
}
