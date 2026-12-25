import { ApiError, type StateDamage, type StatePort } from '@ferretry/kernel/contract';
import { type Word, type WordSpace, WORDS } from '../../contract/index.ts';
import type { WordStore } from '../lib/book.ts';

const nameOf = ({ kind, id }: WordSpace): string => `${kind}-${id}`;
const damaged = (damage: StateDamage): ApiError => new ApiError(503, damage.sentence, 'store_damaged');

/** The words of each namespace in a file of its own (`state/ul/words/item-A12.json`). */
export class WordFiles implements WordStore {
  constructor(private readonly state: StatePort) {}

  async read(space: WordSpace): Promise<readonly Word[]> {
    const read = await this.state.read(WORDS, nameOf(space));
    if (!read.ok) throw damaged(read.error);
    return read.value?.words ?? [];
  }

  async update(space: WordSpace, change: (words: readonly Word[]) => readonly Word[]): Promise<readonly Word[]> {
    const written = await this.state.update(
      WORDS,
      current => ({ format: 1 as const, words: [...change(current?.words ?? [])] }),
      nameOf(space),
    );
    if (!written.ok) throw damaged(written.error);
    return written.value.words;
  }
}
