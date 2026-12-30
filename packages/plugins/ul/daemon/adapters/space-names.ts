import type { Cancel, Clock, Contribution } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  MAX_SPACE_NAMES,
  partKey,
  SPACE_NAMES_TIMEOUT_MS,
  type SpaceNames,
  type SpaceThing,
} from '../../contract/index.ts';
import type { WordWarn } from '../lib/book.ts';
import type { PartKeys } from '../lib/subjects.ts';

/**
 * The keys of the parts a text belongs to, from everybody that contributes to `ul.spaces`. Never throws and never waits long: one
 * contributor is given {@link SPACE_NAMES_TIMEOUT_MS} ms on the kernel clock, and one that is late, throws or answers with anything but a list of texts
 * gives no names and is named in the log. The names are put in order (the contributors' order, each one's own nearest first), made into
 * keys (what is no name is left out, two names of one key are one), and at most {@link MAX_SPACE_NAMES} are kept. With nobody
 * contributing there are none, and a read is what it was.
 */
export function partKeysFrom(
  contributions: () => readonly Contribution<SpaceNames>[],
  warn: WordWarn,
  clock: Pick<Clock, 'after'>,
  timeoutMs: number = SPACE_NAMES_TIMEOUT_MS,
): PartKeys {
  const ask = async ({ id, item }: Contribution<SpaceNames>, thing: SpaceThing): Promise<readonly string[]> => {
    let cancel: Cancel = () => undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        cancel = clock.after(milliseconds(timeoutMs), () => reject(new Error(`no answer in ${String(timeoutMs)} ms`)));
      });
      const answer: unknown = await Promise.race([item.names(thing), late]);
      if (Array.isArray(answer) && answer.every((name): name is string => typeof name === 'string')) return answer;
      warn('a source of part names answered with something that is no list of names, so it gives none', { source: id });
      return [];
    } catch (error) {
      warn('a source of part names failed or was late, so it gives none', {
        source: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    } finally {
      cancel();
    }
  };
  return async thing => {
    const sources = contributions();
    if (sources.length === 0) return [];
    const answers = await Promise.all(sources.map(source => ask(source, thing)));
    const keys = new Set<string>();
    for (const name of answers.flat()) {
      const key = partKey(name);
      if (key !== undefined) keys.add(key);
      if (keys.size >= MAX_SPACE_NAMES) break;
    }
    return [...keys];
  };
}
