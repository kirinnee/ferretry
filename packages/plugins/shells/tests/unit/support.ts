/** In-memory stand-ins for what the shells service is given: config, state, nix, events. */
import type {
  ConfigCollectionDef,
  ConfigFileDef,
  ConfigPort,
  ConfigWriteOutcome,
  EventsPort,
  Log,
  StatePort,
} from '@ferretry/kernel/contract';
import { err, ok, type Instant, type Result } from '@ferretry/std';
import type { NixTool } from '../../daemon/lib/nix-tool.ts';
import type { FlakeFacts } from '../../daemon/lib/source.ts';
import { createShellsService, type ShellsService } from '../../daemon/lib/service.ts';
import type { NixFacts } from '../../contract/index.ts';

type Def = ConfigFileDef<any> | ConfigCollectionDef<any>;

export const HASH_A = `sha256-${'A'.repeat(43)}=`;
export const HASH_B = `sha256-${'B'.repeat(43)}=`;
export const REV_A = 'a'.repeat(40);
export const REV_B = 'b'.repeat(40);

/**
 * An in-memory config tree: a `ConfigPort` writing with the kernel's real `ConfigWriteOutcome`s. `hold`: every write is
 * held for the owner with these sentences (written, not in effect, nothing stored here). `forced`: every write and
 * remove answers with exactly this outcome and stores nothing. Neither: a write is stored and answers `written`.
 */
function configTree(initial: Record<string, unknown> = {}, hold?: readonly string[], forced?: ConfigWriteOutcome) {
  const documents = new Map<string, unknown>(Object.entries(initial));
  const calls: { op: 'write' | 'remove'; where: string; text?: string }[] = [];
  const keyOf = (def: Def, name: string | undefined): string =>
    def.shape === 'file' ? def.file : `${def.collection}/${name}`;
  const port: ConfigPort = {
    file: () => undefined,
    collection: def => {
      const out = new Map<string, any>();
      const prefix = def.shape === 'collection' ? `${def.collection}/` : '';
      for (const [key, raw] of documents)
        if (key.startsWith(prefix)) out.set(key.slice(prefix.length), def.schema.parse(raw));
      return out;
    },
    watch: () => () => {},
    prepare: () => () => {},
    watchState: () => () => {},
    etag: async () => 'absent',
    fileState: () => ({ state: 'absent', inEffect: false, sentences: [] }),
    async write(def, name, edit): Promise<ConfigWriteOutcome> {
      const where = keyOf(def, name);
      calls.push({ op: 'write', where, text: typeof edit === 'string' ? edit : JSON.stringify(edit) });
      if (forced !== undefined) return forced;
      if (hold !== undefined)
        return { kind: 'held', etag: `held-${calls.length}`, id: `${where}@held`, sentences: hold };
      if (typeof edit === 'string') documents.set(where, Bun.YAML.parse(edit));
      return { kind: 'written', etag: `etag-${calls.length}`, loosened: [] };
    },
    async writeAsOwner(def, name, edit, options): Promise<ConfigWriteOutcome> {
      return await this.write(def, name, edit, options);
    },
    async writeAsCaller(def, name, edit, options): Promise<ConfigWriteOutcome> {
      return await this.write(def, name, edit, options);
    },
    // This plugin writes one file at a time; a set is not part of what these tests stand in for.
    async writeAll() {
      return { kind: 'refused', reason: 'not_declared', issues: [] };
    },
    async remove(def, name): Promise<ConfigWriteOutcome> {
      calls.push({ op: 'remove', where: keyOf(def, name) });
      if (forced !== undefined) return forced;
      documents.delete(keyOf(def, name));
      return { kind: 'written', etag: `etag-${calls.length}`, loosened: [] };
    },
  };
  return { port, documents, calls };
}

function memoryState() {
  const files = new Map<string, unknown>();
  const at = (def: { path: string }, name?: string): string => def.path.replace('*', name ?? '');
  const port = {
    read: async (def: { path: string }, name?: string) => ({ ok: true as const, value: files.get(at(def, name)) }),
    write: async (def: { path: string }, value: unknown, name?: string) => {
      files.set(at(def, name), value);
    },
    list: async (def: { path: string }) => {
      const [prefix, suffix] = def.path.split('*') as [string, string];
      return [...files.keys()]
        .filter(key => key.startsWith(prefix) && key.endsWith(suffix))
        .map(key => key.slice(prefix.length, key.length - suffix.length));
    },
    remove: async (def: { path: string }, name?: string) => {
      files.delete(at(def, name));
    },
  } as unknown as StatePort;
  return { port, files };
}

export interface FakeNix extends NixTool {
  facts_: NixFacts;
  /** What `nix flake metadata` answers, by reference. */
  metadata: Map<string, FlakeFacts>;
  env: Result<Readonly<Record<string, string>>, string>;
  builds: number;
  asked: string[];
}

function fakeNix(): FakeNix {
  const fake: FakeNix = {
    facts_: { present: true, version: '2.24.1', path: 'nix' },
    metadata: new Map(),
    env: ok({ PATH: '/nix/store/x/bin:/usr/bin', GIT_SSL: 'x' }),
    builds: 0,
    asked: [],
    async facts() {
      return fake.facts_;
    },
    async flakeMetadata(reference) {
      fake.asked.push(reference);
      const found = fake.metadata.get(reference);
      return found === undefined ? err('nix could not read it') : ok(found);
    },
    async defaultNixpkgs() {
      return fake.flakeMetadata('nixpkgs');
    },
    async devEnv() {
      fake.builds += 1;
      return fake.env;
    },
  };
  return fake;
}

export const flakeFacts = (rev = REV_A, narHash = HASH_A, base = 'github:me/shells'): FlakeFacts => ({
  url: `${base}/${rev}?narHash=${encodeURIComponent(narHash)}`,
  rev,
  narHash: narHash as FlakeFacts['narHash'],
});

const silent: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

export function shellsHarness(
  options: {
    initial?: Record<string, unknown>;
    hold?: readonly string[];
    forced?: ConfigWriteOutcome;
    client?: NonNullable<Parameters<typeof createShellsService>[0]['client']>;
    zone?: string;
    /** The `shell` each runtime's own file names, by runtime name (Runtimes' field). Left out: no runtime file names one. */
    runtimeShells?: Readonly<Record<string, string>>;
    /** Runtimes' answer fails (it is off or broken) instead of naming a shell. */
    runtimeShellFails?: true;
    /** Runtimes never answers (it hangs): the timer the start waits on is the fake clock's, fired by the test. */
    runtimeShellHangs?: true;
  } = {},
) {
  const warned: Array<{ message: string; fields: unknown }> = [];
  const timers: { delayMs: number; fire: () => void; cancelled: boolean }[] = [];
  const log: Log = {
    ...silent,
    warn: (message: string, fields?: Parameters<Log['warn']>[1]) => void warned.push({ message, fields }),
  };
  const tree = configTree(options.initial, options.hold, options.forced);
  const state = memoryState();
  const nix = fakeNix();
  const published: { event: string; payload: unknown }[] = [];
  const events = {
    publish: (event: { name: string }, payload: unknown) => void published.push({ event: event.name, payload }),
  } as unknown as EventsPort;
  const service: ShellsService = createShellsService({
    config: tree.port,
    state: state.port,
    nix,
    clock: {
      now: () => '2026-11-07T10:00:00.000Z' as Instant,
      after: (delay, fire) => {
        const timer = { delayMs: Number(delay), fire, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
    events,
    log,
    ...(options.client === undefined ? {} : { client: options.client }),
    ...(options.zone === undefined ? {} : { zone: options.zone }),
    ...(options.runtimeShells === undefined &&
    options.runtimeShellFails === undefined &&
    options.runtimeShellHangs === undefined
      ? {}
      : {
          runtimeShell: async (runtime: string) => {
            if (options.runtimeShellFails) throw new Error('runtimes is not answering');
            if (options.runtimeShellHangs) return await new Promise<string | undefined>(() => undefined);
            return options.runtimeShells?.[runtime];
          },
        }),
  });
  return { service, tree, state, nix, published, warned, timers };
}
