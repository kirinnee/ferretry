/**
 * THE LIST PROGRAM: what `fyd work` runs. It lists and searches the files of registered projects, so that the daemon neither
 * holds a hundred thousand names nor stands still while they are read. The kernel starts it at the first question, ends it
 * when nobody has asked for a while, and gives it the daemon's own fenced, read-only way to a folder (`context.reading`).
 *
 * It answers one method and asks the daemon nothing. The daemon looks at every name again before it shows one.
 */
import type { BusResult, BusPayload, HostedProgramFactory } from '@ferretry/kernel/contract/bus';
import { DEFAULT_PROJECT_INDEX_LIMITS, PATIENT_PROJECT_INDEX_LIMITS } from '../daemon/features/files/build.ts';
import { ProjectIndexCache } from '../daemon/features/files/cache.ts';
import { indexer } from '../daemon/features/files/indexer.ts';
import { heldLists } from '../daemon/features/files/lists.ts';
import { LISTS_METHOD, ListsAskSchema } from '../daemon/features/files/wire.ts';

const program: HostedProgramFactory = {
  word: 'work',
  owner: 'projects',
  build: async ({ reading, clock }) => {
    if (reading === undefined) return { refused: 'the daemon named no places, so this program may read no folder' };
    const kernel = { roots: reading.roots, spawn: reading.spawn, paths: { home: reading.home }, clock };
    const lists = heldLists(
      new ProjectIndexCache(
        indexer(kernel, { first: DEFAULT_PROJECT_INDEX_LIMITS, patient: PATIENT_PROJECT_INDEX_LIMITS }),
        () => clock.nowMs(),
      ),
    );
    return {
      methods: { [LISTS_METHOD]: { effect: 'none' } },
      handlers: {
        [LISTS_METHOD]: async (body): Promise<BusResult<BusPayload>> => {
          const ask = ListsAskSchema.safeParse(body);
          if (!ask.success)
            return {
              ok: false,
              error: { code: 'refused', reason: 'invalid', sentence: 'That is no question about a project.' },
            };
          return { ok: true, value: await lists(ask.data) };
        },
      },
      stop: async () => undefined,
    };
  },
};

export default program;
