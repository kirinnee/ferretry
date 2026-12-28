/**
 * The rows of a file written in pieces, once more at the integration tier: they go through the REAL host adapters
 * (`node-fs.ts`, `pinned/descriptor-folder.ts`, with and without a path to an open folder), whose lines only this tier's report judges.
 * `root-pieces.ts` itself is judged by the unit tier, which owns the rows.
 */
import '../../unit/host/root-pieces.test.ts';
