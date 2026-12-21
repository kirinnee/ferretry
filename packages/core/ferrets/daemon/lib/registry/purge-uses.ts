import type { Cancel } from '@ferretry/kernel/contract';
import type { FerretId } from '../../../contract/index.ts';

export const PURGE_USES_UNREADABLE = 'its unfinished work could not be checked';

interface UnfinishedUse {
  inUse(ferret: FerretId): Promise<string | undefined>;
}

/** Ask current owners once per purge pass. A broken or late answer refuses this pass, never a later one. */
export function purgeUses(deps: {
  readonly sources: () => readonly UnfinishedUse[];
  readonly after: (ms: number, fire: () => void) => Cancel;
  readonly answerWaitMs: number;
}): (ferret: FerretId) => Promise<string | undefined> {
  return async ferret => {
    let cancel: Cancel | undefined;
    try {
      const sources = deps.sources();
      if (sources.length === 0) return undefined;
      const late = new Promise<never>((_resolve, reject) => {
        cancel = deps.after(deps.answerWaitMs, () => reject(new Error('unfinished work check timed out')));
      });
      const answers = await Promise.race([
        Promise.all(
          sources.map(async source => {
            const answer: unknown = await source.inUse(ferret);
            if (answer !== undefined && (typeof answer !== 'string' || answer.trim() === ''))
              throw new Error('unfinished work check did not answer a sentence');
            return answer as string | undefined;
          }),
        ),
        late,
      ]);
      return answers.find(answer => answer !== undefined);
    } catch {
      return PURGE_USES_UNREADABLE;
    } finally {
      cancel?.();
    }
  };
}
