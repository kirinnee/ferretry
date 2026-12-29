import type { AsksApiV2, AskRef } from '@ferretry/core-asks/contract/v2';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { UlEndpoints, type WordSpace, WordSpaceSchema } from '../contract/index.ts';
import { TooManyWordsError, type WordBook } from './lib/book.ts';

/**
 * The two routes. The owner reads and writes every namespace; a ferret only the item or topic it raised, and a stranger's answers it like
 * one that does not exist.
 */
export function ulRoutes(book: WordBook, asks: Pick<AsksApiV2, 'show' | 'readAgenda'>) {
  const spaceOf = async (call: CallContext, params: Readonly<Record<string, string>>): Promise<WordSpace> => {
    const parsed = WordSpaceSchema.safeParse({ kind: params.kind, id: params.id }); // task and ferret: the next piece
    if (!parsed.success) throw new ApiError(400, 'name an item (A12), a topic or a project', 'invalid_place');
    const space = parsed.data;
    const ferret = ferretOf(call);
    if (space.kind === 'project') {
      if (ferret !== undefined)
        throw new ApiError(403, 'only the owner explains words for a whole project', 'forbidden');
      return space;
    }
    const ask = await asks.show(space.id as AskRef);
    const isTopic = ask?.type === 'topic';
    if (ask === undefined || isTopic !== (space.kind === 'topic') || (ferret !== undefined && ask.from !== ferret))
      throw new ApiError(404, `there is no such ${space.kind}`, 'not_found');
    return space;
  };
  /**
   * The places a read goes through, nearest first. An item's words come with its topic's; a ferret gets the topic's only when it
   * raised the topic too, so it never reads words of a place it has no right to.
   */
  const placesOf = async (call: CallContext, space: WordSpace): Promise<[WordSpace, ...WordSpace[]]> => {
    if (space.kind !== 'item') return [space];
    const topic = (await asks.readAgenda?.(space.id as AskRef))?.topic;
    if (topic === undefined || topic === space.id) return [space];
    const ferret = ferretOf(call);
    if (ferret !== undefined && (await asks.show(topic))?.from !== ferret) return [space];
    return [space, { kind: 'topic', id: topic }];
  };
  return serveEndpoints(UlEndpoints, {
    words: async ({ call, params }) => ({
      words: await book.words(...(await placesOf(call, await spaceOf(call, params)))),
    }),
    change: async ({ call, params, body }) => {
      const space = await spaceOf(call, params);
      try {
        return { words: await book.change(space, body) };
      } catch (error) {
        if (error instanceof TooManyWordsError) throw new ApiError(409, error.message, 'too_many_words');
        throw error;
      }
    },
  });
}
