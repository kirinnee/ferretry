import { MAP_LIMITS, type MapFile } from '../../contract/index.ts';

/** Where a ferret's own steps and notes are kept. A file that cannot be read rejects, and is never written over. */
export interface MapStore {
  read(ferret: string): Promise<MapFile>;
  /** One change after the other; `change` answers the file it was given to write nothing. */
  update(ferret: string, change: (file: MapFile) => MapFile): Promise<void>;
  remove(ferret: string): Promise<void>;
}

/** A word of the ferret's that cannot be kept, said as the sentence it reads. */
export class MapRefusal extends Error {
  override readonly name = 'MapRefusal';
}

/** One plain line of at most `most` letters: refused when it is longer, for a cut promise is another promise. */
export function oneLine(raw: string, most: number, what: string): string {
  const text = raw.replaceAll(/\s+/gu, ' ').trim();
  const letters = [...text].length;
  if (letters > most) throw new MapRefusal(`${what} is one line of at most ${most} letters, this one has ${letters}`);
  return text;
}

const without = <Value>(
  record: Readonly<Record<string, Value>>,
  gone: (key: string) => boolean,
): Record<string, Value> => Object.fromEntries(Object.entries(record).filter(([key]) => !gone(key)));

/** What a ferret says itself on its map: the next step of a thing, its notes, and what is over. */
export class MapBook {
  constructor(private readonly store: MapStore) {}

  async of(ferret: string): Promise<MapFile> {
    return await this.store.read(ferret);
  }

  /** Sets the next step of a thing, or takes it away with an empty text. `living`: every thing on the map now; a step of anything else is dropped. */
  async step(
    ferret: string,
    key: string,
    text: string,
    at: string,
    living: ReadonlySet<string> | undefined,
  ): Promise<string | undefined> {
    let replaced: string | undefined;
    await this.store.update(ferret, file => {
      replaced = file.steps[key]?.text;
      const kept = without(file.steps, each => each === key || (living !== undefined && !living.has(each)));
      if (text !== '' && Object.keys(kept).length >= MAP_LIMITS.steps)
        throw new MapRefusal(`the map keeps at most ${MAP_LIMITS.steps} next steps`);
      return { ...file, steps: text === '' ? kept : { ...kept, [key]: { text, at } } };
    });
    return replaced;
  }

  /** Keeps a note; the same words while that note is open are that note, so a command run twice promises once. */
  async note(ferret: string, text: string, at: string): Promise<string> {
    let id = '';
    await this.store.update(ferret, file => {
      const open = file.notes.find(note => note.text === text);
      if (open !== undefined) {
        id = open.id;
        return file;
      }
      if (file.notes.length >= MAP_LIMITS.notes)
        throw new MapRefusal(`the map keeps at most ${MAP_LIMITS.notes} notes: close one first`);
      const number = file.lastNote + 1;
      id = `N${number}`;
      return { ...file, lastNote: number, notes: [...file.notes, { id, text, at }] };
    });
    return id;
  }

  /** The words of the note that was closed, or `undefined` when there is none of that id. */
  async closeNote(ferret: string, id: string): Promise<string | undefined> {
    let words: string | undefined;
    await this.store.update(ferret, file => {
      words = file.notes.find(note => note.id === id)?.text;
      return words === undefined ? file : { ...file, notes: file.notes.filter(note => note.id !== id) };
    });
    return words;
  }

  /** From now on nothing that came from, or became of, this ferret before `at` stands on the map. */
  async end(ferret: string, other: string, at: string): Promise<void> {
    await this.store.update(ferret, file => {
      // The oldest go first: each is a ferret nothing is owed to since.
      const kept = Object.entries(file.ended)
        .filter(([key]) => key !== other)
        .toSorted(([, one], [, two]) => two.localeCompare(one))
        .slice(0, MAP_LIMITS.ended - 1);
      return { ...file, ended: { ...Object.fromEntries(kept), [other]: at } };
    });
  }

  async forget(ferret: string): Promise<void> {
    await this.store.remove(ferret);
  }
}
