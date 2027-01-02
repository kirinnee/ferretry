import { createHash } from 'node:crypto';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretId, FerretsApi, LaunchRecord } from '@ferretry/core-ferrets/contract';
import { BUILD_TIME, type JobSpec, type StatePort } from '@ferretry/kernel/contract';
import { type Instant, milliseconds } from '@ferretry/std';
import { START_SIZE_STATE, type StartSizeFile } from '../../../contract/start-size.ts';
import type { AnalyticsPricingRate } from '../../../contract/index.ts';
import type { FoldReads } from '../../lib/context/fold-reads.ts';
import { fixedLoadOf } from '../../lib/context/fixed-load.ts';
import { isDue, type LargerStart, largerStart, largerStartWords, startSizeFor, withStart } from './rule.ts';

const CLAUDE_CODE = 'claude-code';
const HOUR_MS = 60 * 60_000;
/** One look reads few transcripts, and of each only its beginning is needed: the rest waits for the next look. */
const READS_PER_LOOK = 20;
const READ_BYTES = 2 * 1024 * 1024;
const LOOK_MS = 20_000;

export interface StartSizeDeps {
  readonly kernel: {
    readonly clock: { nowMs(): number; now(): Instant };
    readonly jobs: { add(job: JobSpec): void };
    readonly state: Pick<StatePort, 'read' | 'write'>;
  };
  readonly ferrets: Pick<FerretsApi, 'list' | 'launchRecord' | 'harnessInstall'>;
  readonly reads: Pick<FoldReads, 'read'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly asks: () => Pick<AsksApiV2, 'raise'> | undefined;
}

/** What a start must have in common with another to be compared with it; a name only ever enters as a part of the digest. */
const groupOf = (launch: LaunchRecord, model: string, runtime: string): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        runtime,
        model,
        launch.entries
          .filter(entry => entry.kind !== 'brief' && entry.kind !== 'instruction-file')
          .map(entry => `${entry.kind} ${entry.name}`)
          .sort(),
      ]),
    )
    .digest('hex')
    .slice(0, 32);

/**
 * Once an hour: reads the first request of the Claude ferrets started since the last look, and tells the person ONCE, quietly, when a
 * Claude Code update made every start more than 3,000 tokens larger. Spends nothing: it starts no Claude and reads what is there.
 */
export function startSizeJob({ kernel, ferrets, reads, rates, asks }: StartSizeDeps): void {
  const raise = async (larger: LargerStart): Promise<boolean> => {
    const api = asks();
    if (api === undefined) return false;
    const key = `start-size:${larger.version}`;
    await api.raise(
      { kind: 'notice', ...largerStartWords(larger), about: { kind: 'machine' }, raisedBy: 'daemon' },
      { requestId: `usage.${key}`, raiseKey: key },
    );
    return true;
  };
  // How often a ferret was read that has no first number yet. Those wait behind the ones never read, so none of them stops the count.
  let tries = new Map<string, number>();
  const look = async (): Promise<void> => {
    const install = ferrets.harnessInstall?.(CLAUDE_CODE)?.install;
    if (install?.found !== true || ferrets.launchRecord === undefined) return;
    const kept = await kernel.state.read(START_SIZE_STATE);
    const stored: StartSizeFile | undefined = kept.ok ? kept.value : undefined;
    let file = startSizeFor(stored, {
      version: install.version.slice(0, 64),
      build: BUILD_TIME,
      at: kernel.clock.now(),
    });
    if (file.told) return;
    const catalog = await rates();
    const deadline = kernel.clock.nowMs() + LOOK_MS;
    let read = 0;
    const due = (await ferrets.list()).filter(one => one.harness === CLAUDE_CODE && isDue(file, one));
    tries = new Map(due.map(one => [one.id, tries.get(one.id) ?? 0]));
    const triesOf = (id: string): number => tries.get(id) ?? 0;
    for (const ferret of due.toSorted((a, b) => triesOf(a.id) - triesOf(b.id))) {
      if (read >= READS_PER_LOOK || kernel.clock.nowMs() >= deadline) break;
      const launch = await ferrets.launchRecord(ferret.id as FerretId).catch(() => undefined);
      if (launch === undefined) continue;
      read += 1;
      tries.set(ferret.id, triesOf(ferret.id) + 1);
      const seen = await reads
        .read(ferret.id as FerretId, catalog, false, { bytes: READ_BYTES, deadline })
        .catch(() => undefined);
      if (seen === undefined) continue;
      // The same figure the Context view calls "not recorded": the first request without what Ferretry, the project and the brief added.
      const own = fixedLoadOf({
        ferret: ferret.id as FerretId,
        harness: ferret.harness,
        fold: seen.fold,
        status: seen.status,
        launch,
        why: '',
      }).unrecorded;
      if (own === null) continue;
      file = withStart(file, {
        ferret: ferret.id,
        group: groupOf(launch, ferret.model ?? '', ferret.runtime ?? ''),
        tokens: own.tokens,
      });
    }
    if (file !== stored) await kernel.state.write(START_SIZE_STATE, file);
    const larger = largerStart(file);
    // Written as told only once the notice stands: a raise that fails is made again at the next look, under the same key, and reads nothing anew.
    if (larger !== undefined && (await raise(larger)))
      await kernel.state.write(START_SIZE_STATE, { ...file, told: true });
  };
  kernel.jobs.add({ id: 'usage-start-size', schedule: { every: milliseconds(HOUR_MS) }, run: look });
}
