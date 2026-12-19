import { defineState } from '@ferretry/kernel/contract';

/**
 * The board's one database (`state/board/board.sqlite`): cards, their events, their links and the id counter, on a
 * worker thread (`kernel/worker-db`). `store: 'sqlite'`, never `sqlite-cache`: the file holds the request log and the
 * card rows, which a format change must never wipe. There is no migration: another format is the kernel's damage path.
 */
export const BoardDbFile = defineState({ name: 'board', path: 'board.sqlite', store: 'sqlite', format: 1 });
