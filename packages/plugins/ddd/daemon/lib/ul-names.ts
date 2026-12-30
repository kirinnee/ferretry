import type { SpaceNames } from '@ferretry/plugin-ul/contract';
import { MAX_SPACE_NAMES } from '@ferretry/plugin-ul/contract';
import type { MarkBook } from './mark-book.ts';
import type { Things } from './things.ts';

/**
 * The names of the contexts a text stands in, for UL's `ul.spaces` hook: UL reads the words of a part of the project by this name. The
 * names are the mark's, letter for letter, nearest first, and never more than the hook takes.
 *
 * A TASK gives its own mark. An ITEM gives its own mark, else that of the tasks it is about. A TOPIC gives only the mark of its OWN: the
 * contexts of its tasks are not the topic's (the page of a topic shows them, which is a different thing), so a topic with marked tasks and
 * no mark of its own gives none.
 */
export function ulNames(things: Pick<Things, 'shown'>, book: Pick<MarkBook, 'of'>): SpaceNames {
  return {
    names: async thing => {
      const mark = thing.kind === 'topic' ? await book.of(thing.id) : await things.shown(thing);
      return mark === undefined ? [] : mark.contexts.map(context => context.name).slice(0, MAX_SPACE_NAMES);
    },
  };
}
