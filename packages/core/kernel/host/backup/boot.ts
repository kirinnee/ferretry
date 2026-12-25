/**
 * The copy's two touch points with the boot, in one place so `host.ts` only calls them: `beforeOpen` runs under the
 * home lock before `openHome` opens anything (a boot phase of its own, `copy`), and `afterOpen` / `afterServing` write
 * what the copy promised once the home is open and once the build has SERVED.
 *
 * The record is written through the copy's own disk, not the host's file port: the host's port is what the plugins'
 * stores count and fault-test, and a record that cannot be written must be a line in the log, never a stopped start.
 */
import { composeCopySkips } from '../../manifest/copy-skips.ts';
import type { Manifest } from '../../manifest/types.ts';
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
import { type Build, LAST_BUILD_PATH, type LastBuild } from './records.ts';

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
  /** Writes the record of this build (after the home is open, before anything else is written). Answers a line when it could not. */
  afterOpen(): Promise<readonly string[]>;
  /** Marks this build served and gives up the copies beyond the two kept. A failure is a line, not a stop. */
  afterServing(): Promise<readonly string[]>;
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? 'an error';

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
  let record: LastBuild | undefined;
  const write = async (): Promise<void> => {
    if (record !== undefined) await disk.writeAtomic(`${home}/${LAST_BUILD_PATH}`, serializeLastBuild(record), 0o600);
  };
  return {
    outcome,
    build,
    async afterOpen() {
      if (outcome.kind === 'refused') return [];
      try {
        // A copy writes the record itself, before the home opens; a new home, and a start that needed no copy, find it here.
        const current = await readLastBuild(disk, home);
        record = recordFor(build, input.nowMs(), current);
        if (record !== current) await write();
        return [];
      } catch (error) {
        return [
          `could not record which build this is (${codeOf(error)}); the next start will copy your data again before it opens it`,
        ];
      }
    },
    async afterServing() {
      if (record === undefined || outcome.kind === 'refused') return [];
      try {
        record = await markServedAndPrune(disk, home, record, input.nowMs());
        await write();
        return [];
      } catch (error) {
        return [`could not tidy the copies of your data after serving (${codeOf(error)})`];
      }
    },
  };
}
