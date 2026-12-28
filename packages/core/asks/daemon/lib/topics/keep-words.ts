import type { Statement } from '@ferretry/kernel/worker-db';
import { MAX_KEPT_ANSWERS } from '../../../contract/v2/index.ts';
import { MAX_VERSIONS } from '../store/statements.ts';

/**
 * WHAT A FERRET ANSWERED IS KEPT (History, 174). Every whole write of an item is an `ask_versions` row already. The newest {@link MAX_VERSIONS} stay whole
 * ("What changed" reads them); an older one is cut down to its WORDS: the title, what it said, the round it stood in and who wrote it. There
 * is no table of its own, on purpose: an older program calls a store with a table it does not know damaged, and the way back would be shut. For the same
 * reason a row cut down keeps the shape of a version (`document` with no rounds), so an older program reads it as an old, short one.
 */
const NTH = (keep: number): string =>
  `(SELECT v FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1 OFFSET ${String(keep - 1)})`;

const WORDS_ONLY = `json_object(
  'title', json_extract(content_json, '$.title'),
  'why', json_extract(content_json, '$.why'),
  'context', '',
  'by', json_extract(content_json, '$.by'),
  'document', json_object(
    'whereWeAre', json_extract(content_json, '$.document.whereWeAre'),
    'rounds', json('[]'),
    'links', json('{"tasks":[],"artifacts":[]}')),
  'said', json_object(
    'round', json_array_length(content_json, '$.document.rounds') - 1,
    'need', json_extract(content_json, '$.document.page.need')))`;

/** The round a version stood in when it was written, whole or cut down: how many rounds were answered before it. */
export const ROUND_OF = (row: string): string =>
  `coalesce(json_extract(${row}.content_json, '$.said.round'), json_array_length(${row}.content_json, '$.document.rounds') - 1)`;

/**
 * Of the versions of one agenda all but the newest `whole` keep their words alone, and past {@link MAX_KEPT_ANSWERS} the oldest of those go. The LAST
 * version of every round is never cut: it is the one the owner answered, so what a yes was given to can be read as it stood.
 */
export const keepWords = (id: number, whole: number = MAX_VERSIONS): Statement[] => [
  {
    sql: `UPDATE ask_versions AS old SET content_json = ${WORDS_ONLY}
          WHERE ask_id = ? AND v < ${NTH(whole)} AND json_type(content_json, '$.document.rounds') = 'array' AND json_type(content_json, '$.said') IS NULL
            AND EXISTS (SELECT 1 FROM ask_versions AS later WHERE later.ask_id = old.ask_id AND later.v > old.v AND ${ROUND_OF('later')} = ${ROUND_OF('old')})`,
    params: [id, id],
  },
  {
    sql: `DELETE FROM ask_versions WHERE ask_id = ? AND v < ${NTH(MAX_KEPT_ANSWERS)} AND json_type(content_json, '$.said') IS NOT NULL`,
    params: [id, id],
  },
];
