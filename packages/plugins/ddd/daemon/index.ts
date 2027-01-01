import type { AskRef } from '@ferretry/core-asks/contract/v2';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { WorkFolderContexts } from './adapters/context-files.ts';
import { MarkFiles } from './adapters/mark-files.ts';
import { MarkBook } from './lib/mark-book.ts';
import { dddPlaces } from './lib/place-source.ts';
import { Things } from './lib/things.ts';
import { ulNames } from './lib/ul-names.ts';
import { dddRoutes } from './routes.ts';

/** ddd's daemon half: reads a project's contexts, keeps which thing stands in which, and says it in the general places. */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses }) {
    const book = new MarkBook(new MarkFiles(kernel.state, kernel.log));
    const files = new WorkFolderContexts(kernel.roots);
    const things = new Things(
      {
        task: async id => await uses.board.current()?.card(id),
        ask: async ref => await needs.asks.show(ref),
        itemTasks: async (ref: AskRef) => (await needs.asks.readAgenda?.(ref))?.agenda.links.tasks ?? [],
        mayTouch: (caller, target) => needs.ferrets.mayTouch(caller, target),
      },
      book,
    );
    // The first page of rows waits a fifth of a second for all plugins together, so the marks are read before anybody asks.
    kernel.jobs.add({
      id: 'marks',
      schedule: { onceAfterStart: true, delay: milliseconds(0) },
      run: async () => await book.warm(),
    });
    // Made once: it remembers which projects it told that they have no contexts file, and that is once each, not after every verb.
    const placeSource = dddPlaces(things, files, kernel.identity.binaries.client);
    return {
      routes: dddRoutes(book, things, files),
      hooks: {
        places: () => [{ id: 'ddd', item: placeSource }],
        'ul.spaces': () => [{ id: 'ddd', item: ulNames(things, book) }],
      },
    };
  },
});
