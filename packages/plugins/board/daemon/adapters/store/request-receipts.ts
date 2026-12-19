import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

/**
 * Whether a caller's request id already holds a stored answer in the board database (a receipt of the standard `requests`
 * table, read without its digest). The lookup is by the table's primary key `(caller, request_id)` (a WITHOUT ROWID
 * table), so it is one key read, never a scan. A database that cannot be read is refused as the store refuses it.
 */
export class SqliteRequestReceipts {
  constructor(private readonly db: BoardDb) {}

  async requested(caller: string, requestId: string): Promise<boolean> {
    const read = await this.db.read<{ one: number }>(
      'SELECT 1 AS one FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
      [caller, requestId],
    );
    if (!read.ok) throw refusalOf(read.error);
    return read.value.length > 0;
  }
}
