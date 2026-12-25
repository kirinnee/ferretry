import type { ProseTerm, ProseWords, ShownText } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { UlEndpoints, type ShownWord, type WordSpace } from '../contract/index.ts';

const NONE: readonly ProseTerm[] = [];
/** How many texts' words are remembered after their page closed, so a page opened again shows them at once. */
const REMEMBERED = 50;

const FROM = { item: 'From this item', topic: 'From the topic', project: 'From the project' } as const;

/** Which namespace a shown text asks for: the nearest it names (the daemon adds the farther ones). A task's words are Board's. */
export const spaceOf = (shown: ShownText): WordSpace | undefined =>
  shown.item !== undefined
    ? { kind: 'item', id: shown.item }
    : shown.topic !== undefined
      ? { kind: 'topic', id: shown.topic }
      : undefined;

const termOf = ({ term, aliases, meaning, from }: ShownWord): ProseTerm => ({
  term,
  ...(aliases === undefined ? {} : { aliases }),
  meaning,
  from: FROM[from],
});

interface Held {
  words: readonly ProseTerm[];
  /** The text's stamp the last read was made for. */
  stamp: string | undefined;
  readonly watching: Set<() => void>;
}

/** The words of one machine, read once per open text and again when it is opened anew or rewritten. */
export function proseWords(client: PluginClient): ProseWords {
  const api = endpointsClient(UlEndpoints, client);
  const held = new Map<string, Held>();
  const read = async (key: string, space: WordSpace, entry: Held): Promise<void> => {
    try {
      const { words } = await api.words({ params: { kind: space.kind, id: space.id } });
      const next = words.map(termOf);
      // The same words are the same list: a text is not read again for them.
      if (held.get(key) !== entry || JSON.stringify(next) === JSON.stringify(entry.words)) return;
      entry.words = next.length === 0 ? NONE : next;
      for (const changed of entry.watching) changed();
    } catch {
      // The text stays as it is: with the words read before, or plain.
    }
  };
  return {
    read: shown => {
      const space = spaceOf(shown);
      return space === undefined ? NONE : (held.get(`${space.kind}/${space.id}`)?.words ?? NONE);
    },
    watch: (shown, changed) => {
      const space = spaceOf(shown);
      if (space === undefined) return () => undefined;
      const key = `${space.kind}/${space.id}`;
      const entry: Held = held.get(key) ?? { words: NONE, stamp: undefined, watching: new Set() };
      const first = entry.watching.size === 0;
      held.delete(key);
      held.set(key, entry);
      entry.watching.add(changed);
      if (first || entry.stamp !== shown.stamp) {
        entry.stamp = shown.stamp;
        void read(key, space, entry);
      }
      return () => {
        entry.watching.delete(changed);
        for (const [name, each] of held) {
          if (held.size <= REMEMBERED) break;
          if (each.watching.size === 0) held.delete(name);
        }
      };
    },
  };
}
