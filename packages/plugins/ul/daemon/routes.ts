import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { ShownSubjectSchema, UlEndpoints, type WordSpace } from '../contract/index.ts';
import { TooManyWordsError, type WordBook } from './lib/book.ts';
import { NotThere, type WordPlaces } from './lib/subjects.ts';

/**
 * The two routes. The owner reads and writes every namespace; a ferret only the item or topic it raised, and a stranger's answers like
 * one that does not exist. Only an item's and a topic's words are written.
 */
export function ulRoutes(book: WordBook, places: WordPlaces, changed: (space: WordSpace) => void) {
  const subjectOf = (params: Readonly<Record<string, string>>) => {
    const parsed = ShownSubjectSchema.safeParse({ kind: params.kind, id: params.id });
    if (!parsed.success)
      throw new ApiError(
        400,
        'name an item or topic by its id (A12; a topic is kept under an ask number), a task, a ferret or a project',
        'invalid_place',
      );
    return parsed.data;
  };
  const caller = (call: CallContext) => ({ ferret: ferretOf(call) });
  const refuse = (error: unknown): never => {
    if (error instanceof NotThere) throw new ApiError(404, error.message, 'not_found');
    if (error instanceof TooManyWordsError) throw new ApiError(409, error.message, 'too_many_words');
    throw error;
  };
  return serveEndpoints(UlEndpoints, {
    words: async ({ call, params }) => {
      try {
        return { words: await book.words(await places.of(caller(call), subjectOf(params))) };
      } catch (error) {
        return refuse(error);
      }
    },
    change: async ({ call, params, body }) => {
      try {
        const space = await places.writable(caller(call), subjectOf(params));
        const words = await book.change(space, body);
        changed(space);
        return { words };
      } catch (error) {
        return refuse(error);
      }
    },
  });
}
