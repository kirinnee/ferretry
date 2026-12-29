import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { WordFiles } from './adapters/word-files.ts';
import { WordBook } from './lib/book.ts';
import { ulRoutes } from './routes.ts';

/** UL's daemon half: keeps the words of items and topics and serves the words that hold where a text stands. */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    const book = new WordBook(new WordFiles(kernel.state), (what, detail) => kernel.log.warn(`ul: ${what}`, detail));
    return { routes: ulRoutes(book, needs.asks) };
  },
});
