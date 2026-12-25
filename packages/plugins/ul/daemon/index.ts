import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { WordFiles } from './adapters/word-files.ts';
import { ulParts } from './launch-parts.ts';
import { WordBook } from './lib/book.ts';
import { ulRoutes } from './routes.ts';

/** UL's daemon half: keeps the words, serves them, takes the ones an item is raised with, and tells every new ferret how to explain one. */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    const book = new WordBook(new WordFiles(kernel.state), (what, detail) => kernel.log.warn(`ul: ${what}`, detail));
    return {
      routes: ulRoutes(book, needs.asks),
      hooks: {
        'launch.parts': () => [{ id: 'ul', item: ulParts(kernel.identity.binaries.client) }],
        'agenda.words:ul': { keep: async (item, words) => await book.keep(item, words) },
      },
    };
  },
});
