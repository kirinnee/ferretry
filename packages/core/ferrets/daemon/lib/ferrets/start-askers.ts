import type { StartRequest } from '../../../contract/index.ts';

/**
 * Who may ask for a START (`StartRequest.by`), as a closed table checked at run time. A resume is not here: it goes
 * through `resume()`, which asks `start.decide` itself with `by: 'resume'`.
 */
export const START_ASKERS = {
  owner: true,
  ferret: true,
  pack: true,
  board: true,
  warden: true,
  loop: true,
} as const satisfies Record<StartRequest['by'], true>;
export const START_ASKER_REFUSAL =
  'a start is asked for by the owner, a ferret, a pack, the board, a loop or the Warden; a resume is asked for through resume';
