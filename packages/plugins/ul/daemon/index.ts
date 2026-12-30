import { implementDaemon } from '@ferretry/kernel/manifest';
import { UlSpaces, UlWordsChanged } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ProjectWordFiles } from './adapters/project-words.ts';
import { partKeysFrom } from './adapters/space-names.ts';
import { WordFiles } from './adapters/word-files.ts';
import { wordWorld } from './adapters/world.ts';
import { WordBook, type WordWarn } from './lib/book.ts';
import { WordPlaces } from './lib/subjects.ts';
import { ulRoutes } from './routes.ts';

/**
 * UL's daemon half: keeps the words of items and topics, reads a project's from the `UL.yaml` of its repository, and serves the words
 * that hold where a text stands. Projects and Board are optional: with either off, the namespace it names is not read.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses, hooks }) {
    const warn: WordWarn = (what, detail) => kernel.log.warn(`ul: ${what}`, detail);
    const world = wordWorld({
      asks: needs.asks,
      ferrets: needs.ferrets,
      projects: () => uses.projects.current(),
      board: () => uses.board.current(),
    });
    const projects = new ProjectWordFiles(
      kernel.roots,
      async project => (await uses.projects.current()?.find(project as never))?.path,
      warn,
    );
    const book = new WordBook(new WordFiles(kernel.state), projects, warn);
    return {
      routes: ulRoutes(
        book,
        new WordPlaces(
          world,
          partKeysFrom(() => hooks.contributions(UlSpaces), warn, kernel.clock),
        ),
        space => {
          if (space.kind !== 'project') kernel.events.publish(UlWordsChanged, { kind: space.kind, id: space.id });
        },
      ),
    };
  },
});
