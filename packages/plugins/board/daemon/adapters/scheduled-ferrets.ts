/**
 * The ferrets the scheduler starts, resumes and stops (Work wiring E6): the one place that knows which Ferrets call answers each
 * thing the dispatcher asks, so the dispatcher imports none of Ferrets.
 *
 * - A HELPER is started `by: 'board'` with its lead as `parent`, ALWAYS: Part M's lineage rule reads `parent` alone, so a helper
 *   with no parent would read as a lead. It is started FOR its lead (an agent's origin: fenced out of the state home), under the
 *   task's own start key, so a start replayed after a crash is the same ferret.
 * - A resume is an agent's, never the daemon's unfenced recovery.
 * - Every refusal is returned as a sentence, never thrown: one task's refused start never stops the others.
 */
import { type FerretsApi, AGENT_ORIGIN, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { TaskId } from '../../contract/index.ts';
import type { HolderEnd } from '../lib/work/holder-action.ts';

/** What one helper start asks for. */
export interface HelperStart {
  readonly folder: string;
  readonly title: string;
  readonly prompt: string;
  /** The task it is started on, named to Ferrets so that the launch knows it. */
  readonly task: TaskId;
  /** The topic's lead: the helper's parent. */
  readonly lead: string;
  /** The start's name (`work:<task>:<starts>`): the same key twice is one ferret. */
  readonly key: string;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

export class ScheduledFerrets {
  constructor(private readonly ferrets: Pick<FerretsApi, 'start' | 'stop' | 'resume' | 'get'>) {}

  /** Starts a helper under its lead: the ferret's id, or why none was started. */
  async startHelper(job: HelperStart): Promise<Result<string, string>> {
    const lead = FerretIdSchema.safeParse(job.lead);
    if (!lead.success) return err(`its lead ${job.lead} is not a ferret id`);
    try {
      const started = await this.ferrets.start(
        {
          folder: job.folder,
          parent: lead.data,
          role: 'helper',
          by: 'board',
          prompt: job.prompt,
          options: { title: job.title, mode: 'auto', card: job.task },
        },
        { kind: 'agent', ferret: lead.data },
        { requestId: job.key },
      );
      return started.ok ? ok(started.value as string) : err(started.error.reason);
    } catch (error) {
      return err(wordsOf(error));
    }
  }

  /** Resumes a stopped ferret, with the words it is to be told when it has any; its id, or why it was not. */
  async resume(ferret: string, message?: string): Promise<Result<string, string>> {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return err(`${ferret} is not a ferret id`);
    try {
      const resumed = await this.ferrets.resume(id.data, message, { origin: AGENT_ORIGIN });
      return resumed.ok ? ok(resumed.value as string) : err(resumed.error.reason);
    } catch (error) {
      return err(wordsOf(error));
    }
  }

  /**
   * Why a ferret that is not live ended. Ferrets' own rule (`endedOnPurpose`): its own `signal done` (`completed`) and the owner's
   * stop (`stopped`) are CHOSEN ends; a crash, a lost terminal, a failed start, a record that is gone are nobody's choice.
   */
  async endOf(ferret: string): Promise<HolderEnd> {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return 'crashed';
    const record = await this.ferrets.get(id.data).catch(() => undefined);
    if (record === undefined || record.state !== 'stopped') return 'crashed';
    if (record.cause?.kind === 'completed') return 'finished';
    return record.cause?.kind === 'stopped' ? 'stopped' : 'crashed';
  }

  /**
   * Whether Ferrets' lineage PROVES this ferret is a helper: it was started by another ferret (it has a parent). A ferret whose record
   * cannot be read, or that has no parent (an owner's own session, a lead), is NOT proved a helper, so nothing stops it for a task.
   */
  async isHelper(ferret: string): Promise<boolean> {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return false;
    const record = await this.ferrets.get(id.data).catch(() => undefined);
    return record?.parent !== undefined;
  }

  /** Stops a ferret, recording why. Throws when the stop itself fails (the caller says so). */
  async stop(ferret: string, how: 'polite' | 'now', reason: string): Promise<void> {
    await this.ferrets.stop(FerretIdSchema.parse(ferret), how, reason);
  }
}
