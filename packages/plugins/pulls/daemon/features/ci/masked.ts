/**
 * CI's words on their way out of this machine: every value it keeps secret is a mark in them. A build can print anything, and a step without
 * a name is called by its command. The whole words are masked first and cut after: half of a value is not known to the masker. A masker that
 * cannot answer refuses the read (fail closed).
 */
import type { Redaction } from '@ferretry/kernel/contract';
import { type CiJobLog, type CiRun, JOB_LOG_NAME_MAX, JOB_LOG_STEP_MAX } from '../../../contract/index.ts';

type Masker = Pick<Redaction, 'read'>;

/** Does `work` with one way to mask a text; the same text is masked once. */
async function masking<T>(
  redaction: Masker,
  work: (mask: (text: string) => Promise<string>) => Promise<T>,
): Promise<T> {
  return await redaction.read(async scope => {
    const done = new Map<string, string>();
    return await work(async text => {
      const known = done.get(text);
      if (known !== undefined) return known;
      const masked = scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);
      done.set(text, masked);
      return masked;
    });
  });
}

/** A log as it leaves. The one in memory stays as GitHub gave it, so a value saved after it was read is hidden too. */
export const maskedLog = async (log: CiJobLog, redaction: Masker): Promise<CiJobLog> =>
  await masking(redaction, async mask => {
    const steps: CiJobLog['steps'] = [];
    for (const step of log.steps)
      steps.push({
        ...step,
        name: (await mask(step.name)).slice(0, JOB_LOG_NAME_MAX),
        // A mark can be longer than what it hides: the end is kept, as of every long log.
        text: (await mask(step.text)).slice(-JOB_LOG_STEP_MAX),
      });
    return { ...log, steps };
  });

/** Runs as they leave: the names of the run, its jobs and their steps. */
export const maskedRuns = async (runs: readonly CiRun[], redaction: Masker): Promise<CiRun[]> =>
  await masking(redaction, async mask => {
    const name = async (text: string): Promise<string> => (await mask(text)).slice(0, JOB_LOG_NAME_MAX);
    const out: CiRun[] = [];
    for (const run of runs) {
      const jobs: CiRun['jobs'] = [];
      for (const job of run.jobs) {
        const steps: (typeof job)['steps'] = [];
        for (const step of job.steps) steps.push({ ...step, name: await name(step.name) });
        jobs.push({ ...job, name: await name(job.name), steps });
      }
      out.push({ ...run, name: await name(run.name), jobs });
    }
    return out;
  });
