/** What Asks' retention offer needs of its database (`adapters/store/retention-db.ts` owns the SQL and the indexes it names). */
export interface AsksRetentionStore {
  /**
   * Answered or dismissed asks closed at or before `closedBy`, oldest first, at most `limit` (<= 500). Two index ranges,
   * one per closed state: an open ask has no `closed_at` and an archived one is not in either state.
   */
  dueToArchive(
    closedBy: string,
    limit: number,
  ): Promise<readonly { readonly id: string; readonly at: string; readonly version: number }[]>;
  /**
   * Archives ONE closed ask and keeps only its last version, in one transaction. `open` is an ask that is still open (refused),
   * `already` one archived before, `gone` an id nobody raised. `ferret` is the ferret that raised it, for the event. `version` is the
   * ask's version when the job listed it: the update changes nothing if the ask moved on since (an agenda whose thread went on and was
   * answered again), and that is `moved`.
   */
  archive(input: {
    readonly id: string;
    readonly version?: number;
  }): Promise<
    | { readonly result: 'archived'; readonly ferret?: string }
    | { readonly result: 'already' | 'open' | 'gone' | 'moved' }
  >;
}
