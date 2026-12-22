import type { DaemonIdentity } from '@ferretry/std/sealing';
import type { Instant } from '@ferretry/std';
import type { Redaction } from '@ferretry/kernel/contract';
import { kernelWorkingTree, type WorkingTree } from '../../daemon/lib/git-bundle.ts';
import { type MovedLedger, Relocation } from '../../daemon/lib/relocation.ts';
import { type FakeFerrets, fakeFerrets, fakeSource, type FakeSourceOptions } from './fake-ferrets.ts';
import { bundleSigner, crypto, newIdentity, openOffer, type TestOffer } from './identity.ts';
import { makeMemoryRepository, memoryGitOn, memoryWorkingTree } from './memory-git.ts';
import { makeRepository, realKernel, type Fixture } from './real-git.ts';

const NOW_MS = Date.parse('2026-11-27T12:00:00.000Z');

export interface World {
  readonly relocation: Relocation;
  readonly ferrets: FakeFerrets;
  readonly source: ReturnType<typeof fakeSource>;
  readonly fixture: Fixture;
  readonly sourceIdentity: DaemonIdentity;
  readonly targetIdentity: DaemonIdentity;
  readonly movedLedger: Map<
    string,
    { daemonId: string; ferretId: string; at: Instant; exportId: string; holder: string }
  >;
  now: number;
  /** A fresh offer the target would open, good for five minutes from the world's clock. */
  offer(options?: {
    readonly tamper?: 'signature' | 'key';
    readonly offerId?: string;
    readonly ttlMs?: number;
  }): Promise<TestOffer>;
}

/** One source machine with a ferret in a real git working tree, a target identity, and a clock the test drives. */
export async function world(
  options: FakeSourceOptions & {
    readonly state?: 'idle' | 'working' | 'stopped';
    readonly noTree?: boolean;
    readonly crypto?: typeof crypto;
    readonly knownSecrets?: ReadonlyMap<string, string>;
    readonly profileSecrets?: readonly string[];
    readonly secureBrowser?: boolean;
    readonly runtime?: string;
    readonly redaction?: Redaction;
    readonly recordFails?: boolean;
    /** Wraps the working tree, so a test can change it under the move. */
    readonly wrapTree?: (real: WorkingTree) => WorkingTree;
  } = {},
): Promise<World> {
  // A file that called `runOnMemoryGit()` runs on the in-memory repository: no git process (the real one is in tests/integration).
  const memory = memoryGitOn();
  const fixture = memory ? makeMemoryRepository() : makeRepository();
  const source = fakeSource(options);
  const ferrets = fakeFerrets({
    runtime: options.runtime,
    ...(options.secureBrowser === true ? { secureBrowser: true } : {}),
    state: options.state ?? 'idle',
    source,
    ...(options.noTree === true ? {} : { folder: fixture.folder }),
  });
  const sourceIdentity = await newIdentity();
  const targetIdentity = await newIdentity();
  const movedLedger = new Map<
    string,
    { daemonId: string; ferretId: string; at: Instant; exportId: string; holder: string }
  >();
  const moved: MovedLedger = {
    completed: async exportId => {
      const found = [...movedLedger].find(([, entry]) => entry.exportId === exportId);
      if (found === undefined) return undefined;
      const [ferretId, entry] = found;
      return {
        ferretId,
        holder: entry.holder,
        movedTo: { daemonId: entry.daemonId, ferretId: entry.ferretId, at: entry.at },
      };
    },
    get: async ferret => movedLedger.get(ferret),
    record: async (ferret, entry) => {
      if (options.recordFails) throw new Error('moved ledger unavailable');
      movedLedger.set(ferret, entry);
    },
  };
  const kernel = memory ? undefined : realKernel();
  const self: World = {
    ferrets,
    source,
    fixture,
    sourceIdentity,
    targetIdentity,
    movedLedger,
    now: NOW_MS,
    relocation: new Relocation({
      protect: async () => undefined,
      profileSecrets: async () => options.profileSecrets ?? [],
      signer: bundleSigner(sourceIdentity),
      redaction: options.redaction ?? {
        read: async work =>
          await work({
            text: text => text,
            cells: grid => grid,
            lines: lines => lines,
            secretNamesIn: async bytes =>
              [...(options.knownSecrets ?? [])]
                .filter(([, value]) => Buffer.from(bytes).includes(Buffer.from(value)))
                .map(([name]) => name),
          }),
      },
      crypto: options.crypto ?? crypto,
      ferrets: ferrets.port,
      treeOf: folder => {
        const real = kernel === undefined ? memoryWorkingTree(folder) : kernelWorkingTree(kernel, folder);
        return options.wrapTree === undefined ? real : options.wrapTree(real);
      },
      daemonId: sourceIdentity.daemonId,
      clock: {
        now: () => new Date(self.now).toISOString() as Instant,
        nowMs: () => self.now,
        after: (delay, fn) => {
          const timer = setTimeout(fn, delay);
          return () => clearTimeout(timer);
        },
      },
      moved,
      log: { warn: () => {} },
    }),
    offer: async (opts = {}) =>
      await openOffer(targetIdentity, {
        expiresAtMs: self.now + (opts.ttlMs ?? 5 * 60_000),
        ...(opts.tamper === undefined ? {} : { tamper: opts.tamper }),
        ...(opts.offerId === undefined ? {} : { offerId: opts.offerId }),
      }),
  };
  return self;
}
