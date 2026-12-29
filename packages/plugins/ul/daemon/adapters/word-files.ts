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
    if (read.value !== undefined) return read.value.words;
    // The state port answers a damaged file of this kind as an absent one (`onDamaged.narrower`), so a file that stands there and says nothing is damaged.
    if ((await this.state.version(WORDS, nameOf(space))) !== undefined)
      throw new ApiError(
        503,
        `the words of ${space.kind} ${space.id} cannot be read; nothing was changed`,
        'store_damaged',
      );
    return [];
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
