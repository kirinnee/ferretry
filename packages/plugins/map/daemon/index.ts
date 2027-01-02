import type { FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { MapFiles } from './adapters/map-files.ts';
import { mapCompactionPart } from './launch-parts.ts';
import { MapActs } from './lib/acts.ts';
import { MapBook } from './lib/book.ts';
import { HeldBuilds, MapBuilder } from './lib/build.ts';
import type { MapContent } from './lib/line.ts';
import { PARTS_AT_MOST, partsOf } from './lib/parts.ts';
import { assignedSource, helperSource, owedSource } from './lib/sources/people.ts';
import { branchSource, jobSource } from './lib/sources/things.ts';
import { askSources, taskSource } from './lib/sources/work.ts';
import { timesAt } from './lib/times.ts';
import { mapText } from './lib/words.ts';
import { mapRoutes } from './routes.ts';

/** The map's daemon half: asks every owner of records what a ferret holds, and says it in one list. */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses }) {
    const { asks, ferrets } = needs;
    const book = new MapBook(new MapFiles(kernel.state));
    const nowMs = () => kernel.clock.nowMs();
    const times = timesAt(nowMs());
    const builder = new MapBuilder({
      nameOf: async ferret => (await ferrets.get(ferret))?.name,
      rulesOf: asks.rulesOf === undefined ? undefined : async ferret => await asks.rulesOf!(ferret),
      own: async ferret => await book.of(ferret),
      sources: [
        taskSource(() => uses.board.current()),
        ...askSources(asks.heldWork === undefined ? undefined : async ferret => await asks.heldWork!(ferret)),
        owedSource(() => uses.conversation.current(), ferrets, times),
        jobSource(() => uses.terminals.current(), times),
        helperSource(ferrets),
        branchSource(
          ferrets,
          () => uses.board.current(),
          () => uses.pulls.current(),
          times,
        ),
        assignedSource(ferrets, times),
      ],
      nowMs,
      after: (ms, late) => kernel.clock.after(milliseconds(ms), late),
      failed: (kind, error) =>
        kernel.log.warn('a part of a map is missing', { kind, error: error instanceof Error ? error.name : 'error' }),
    });
    const binary = kernel.identity.binaries.client;
    /** The pages of one build, every saved secret masked. */
    const pagesOf = async (content: MapContent, most?: number): Promise<readonly string[]> => {
      const parts = partsOf(mapText(content, timesAt(content.at)), binary, most === undefined ? {} : { most });
      return await kernel.redaction.read(scope => parts.map(part => scope.text(part)));
    };
    const build = async (ferret: FerretId) => await builder.build(ferret);
    const held = new HeldBuilds(async ferret => await pagesOf(await build(ferret), PARTS_AT_MOST), nowMs);
    return {
      routes: mapRoutes({
        ferrets,
        parts: async ferret => await pagesOf(await build(ferret)),
        heldParts: async ferret => await held.of(ferret),
        acts: new MapActs(
          book,
          build,
          () => uses.board.current(),
          () => String(kernel.clock.now()),
        ),
      }),
      hooks: {
        'launch.parts': () => [{ id: 'map-compaction', item: mapCompactionPart }],
        'ferret.changed': ({ ferret, change }: { readonly ferret: string; readonly change?: string }) => {
          if (change === 'removed')
            void book
              .forget(ferret)
              .catch(error => kernel.log.warn(`the map of ${ferret} could not be removed: ${String(error)}`));
        },
      },
    };
  },
});
