/**
 * The copy's two touch points with the boot, in one place so `host.ts` only calls them: `beforeOpen` runs under the
 * home lock before `openHome` opens anything (a boot phase of its own, `copy`), and `afterOpen` / `afterServing` write
 * what the copy promised once the home is open and once the build has SERVED.
 *
 * The record is written through the copy's own disk, not the host's file port: the host's port is what the plugins'
 * stores count and fault-test, and a record that cannot be written must be a line in the log, never a stopped start.
 */
import {
  type Build,
  COPY_RULES_PATH,
  type CopyRules,
  LAST_BUILD_PATH,
  type LastBuild,
} from '../../contract/copies.ts';
import { composeCopySkips, privateFormats } from '../../manifest/copy-skips.ts';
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
import { putBackBeforeStart } from './put-back.ts';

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
  /** What a put-back of the data did or declined at this start, one line each, for the log once it is open. */
  readonly notes: readonly string[];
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
  const skips = composeCopySkips(input.manifests);
  // The way back for data comes first: an old build that was asked to put a copy back does it before anything else is read.
  const back = await putBackBeforeStart({
    home,
    build,
    skips,
    formats: privateFormats(input.manifests),
    configs: input.manifests,
    nowMs: input.nowMs(),
    disk,
  });
  if (back.kind === 'stopped')
    return {
      outcome: { kind: 'refused', sentence: back.sentence },
      build,
      notes: [],
      afterOpen: async () => [],
      afterServing: async () => [],
    };
  const notes =
    back.kind === 'done'
      ? [`put your data back from backups/${back.copy}: ${back.restored} files restored, ${back.setAside} files the newer version wrote set aside in backups (never deleted)`]
      : back.kind === 'declined'
        ? [back.sentence]
        : [];
  const outcome = await copyBeforeStart({ home, build, skips, nowMs: input.nowMs(), disk });
  let record: LastBuild | undefined;
  const write = async (): Promise<void> => {
    if (record !== undefined) await disk.writeAtomic(`${home}/${LAST_BUILD_PATH}`, serializeLastBuild(record), 0o600);
  };
  return {
    outcome,
    build,
    notes,
    async afterOpen() {
      if (outcome.kind === 'refused') return [];
      try {
        // A copy writes the record itself, before the home opens; a new home, and a start that needed no copy, find it here.
        const current = await readLastBuild(disk, home);
        record = recordFor(build, input.nowMs(), current);
        if (record !== current) await write();
        // The rules this build copies by, for `fy update` to count a copy with before it swaps anything.
        const rules: CopyRules = { format: 1, rules: skips.map(skip => ({ place: skip.place, why: skip.why })) };
        const ruleText = `${JSON.stringify(rules)}\n`;
        if ((await disk.readText(`${home}/${COPY_RULES_PATH}`, 1024 * 1024)) !== ruleText)
          await disk.writeAtomic(`${home}/${COPY_RULES_PATH}`, ruleText, 0o600);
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
