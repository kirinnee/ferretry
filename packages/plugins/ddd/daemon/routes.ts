import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { DddEndpoints, type Mark, type MarkAnswer, ThingIdSchema } from '../contract/index.ts';
import type { MarkBook } from './lib/mark-book.ts';
import { markOf } from './lib/mark.ts';
import type { ContextFiles } from './lib/place-source.ts';
import type { Things } from './lib/things.ts';
import { CONTEXTS_FILE } from './lib/places.ts';
import { noPartsYet, pageLines, tagOf } from './lib/words.ts';

const answerOf = (mark: Mark | undefined): MarkAnswer => ({
  ...(mark === undefined ? {} : { tag: tagOf(mark) }),
  lines: mark === undefined ? [] : [...pageLines(mark)],
  crosses: mark !== undefined && mark.crossings.length > 0,
});

/**
 * The three routes. A context is named by a FERRET, out of the project it works in; the owner reads it in the plan and says it in words when
 * it is wrong. A thing the ferret does not work on answers it like one that does not exist.
 */
export function dddRoutes(book: MarkBook, things: Things, files: ContextFiles) {
  const ferretFrom = (call: CallContext) => {
    const ferret = ferretOf(call);
    if (ferret === undefined)
      throw new ApiError(
        403,
        'a ferret names the context, out of the project it works in: tell it in words',
        'ferret_only',
      );
    return ferret;
  };
  const reached = async (id: string | undefined, ferret: ReturnType<typeof ferretOf>) => {
    const parsed = ThingIdSchema.safeParse(id);
    if (!parsed.success) throw new ApiError(400, 'name a task (F12), an item or a topic (A7)', 'invalid_thing');
    const thing = await things.reach(parsed.data, ferret);
    if (thing === undefined) throw new ApiError(404, `there is no ${parsed.data} you work on`, 'not_found');
    return { id: parsed.data, thing };
  };
  return serveEndpoints(DddEndpoints, {
    contexts: async ({ call }) => {
      const { file, contexts, notes } = await files.read(ferretFrom(call));
      return { ...(file === undefined ? {} : { file }), contexts: [...contexts], notes: [...notes] };
    },
    mark: async ({ call, params }) => {
      const { id } = await reached(params.id, ferretOf(call));
      const mark = await things.shownById(id);
      if (mark !== undefined) return answerOf(mark);
      // A task that goes on, of a project with NO file, read by a person: the page says so and what to ask. Where a file stands and only the mark
      // is missing, where the folder is gone, and for a ferret (its `fy ddd F12` tells it in its own words), it says nothing.
      const holder = ferretOf(call) === undefined ? await things.holderOf(id) : undefined;
      const read = holder === undefined ? undefined : await files.read(holder).catch(() => undefined);
      return read !== undefined && read.file === undefined && read.folderGone !== true
        ? { lines: [noPartsYet(CONTEXTS_FILE)], crosses: false }
        : answerOf(undefined);
    },
    set: async ({ call, params, body }) => {
      const ferret = ferretFrom(call);
      const { id, thing } = await reached(params.id, ferret);
      if (body.contexts.length === 0) {
        await book.set(id, undefined);
        return answerOf(undefined);
      }
      const { contexts, notes } = await files.read(ferret);
      if (contexts.length === 0) throw new ApiError(409, notes.join(' '), 'no_contexts');
      const mark = markOf(contexts, body);
      if (!mark.ok) throw new ApiError(422, mark.error, 'invalid_mark');
      await book.set(id, { ...mark.value, ...thing });
      return answerOf(mark.value);
    },
  });
}
