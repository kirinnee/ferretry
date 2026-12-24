/**
 * The copy's two touch points with the boot, in one place so `host.ts` only calls them: `beforeOpen` runs under the
 * home lock before `openHome` opens anything (a boot phase of its own, `copy`), and `afterOpen` / `afterServing` write
 * what the copy promised once the home is open and once the build has SERVED.
 */
import { composeCopySkips } from '../../manifest/copy-skips.ts';
import type { Manifest } from '../../manifest/types.ts';
import type { HostFs } from '../adapters/node-fs.ts';
import {
  type BeforeStart,
  copyBeforeStart,
  markServedAndPrune,
  readLastBuild,
  recordFor,
  serializeLastBuild,
} from './before-start.ts';
import type { CopyDisk } from './disk.ts';
import { storedFormsDigest, type WorkerProgram } from './forms.ts';
import { LAST_BUILD_PATH, type Build } from './records.ts';

export interface BootCopyInput {
  readonly home: string;
  readonly version: string;
  readonly buildTime: number;
  readonly manifests: readonly Manifest[];
  /** Each plugin's declared worker programs (`DaemonImplementation.workers`). */
  readonly workers: readonly { readonly plugin: string; readonly name: string; readonly url: URL }[];
  readonly disk: CopyDisk;
  readonly nowMs: () => number;
}

export interface BootCopy {
  readonly outcome: BeforeStart;
  readonly build: Build;
  /** Writes the record of this build (after the home is open, before anything else is written). Says what it did. */
  afterOpen(fs: HostFs): Promise<readonly string[]>;
  /** Marks this build served and gives up the copies beyond the two kept. Never throws: a failure is a line, not a stop. */
  afterServing(fs: HostFs): Promise<readonly string[]>;
}

export async function beforeOpen(input: BootCopyInput): Promise<BootCopy> {
  const { home, disk } = input;
  const programs: WorkerProgram[] = [];
  for (const worker of input.workers)
    programs.push({ plugin: worker.plugin, name: worker.name, digest: await disk.programDigest(worker.url) });
  const build: Build = {
    version: input.version,
    buildTime: input.buildTime,
    forms: storedFormsDigest(input.manifests, programs, input.buildTime),
  };
  const outcome = await copyBeforeStart({
    home,
    build,
    skips: composeCopySkips(input.manifests),
    nowMs: input.nowMs(),
    disk,
  });
  let record = await readLastBuild(disk, home);
  return {
    outcome,
    build,
    async afterOpen(fs) {
      if (outcome.kind === 'refused') return [];
      record = recordFor(build, input.nowMs(), record);
      await fs.writeAtomic(`${home}/${LAST_BUILD_PATH}`, serializeLastBuild(record), 0o600);
      return [];
    },
    async afterServing(fs) {
      if (record === undefined || outcome.kind === 'refused') return [];
      try {
        record = await markServedAndPrune(disk, home, record, input.nowMs());
        await fs.writeAtomic(`${home}/${LAST_BUILD_PATH}`, serializeLastBuild(record), 0o600);
        return [];
      } catch (error) {
        return [
          `could not tidy the copies of your data after serving (${(error as NodeJS.ErrnoException).code ?? 'an error'})`,
        ];
      }
    },
  };
}
