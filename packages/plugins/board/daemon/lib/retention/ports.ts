/** What the board's retention offer needs of its database (the adapter owns the SQL and its indexes). */
export interface RetentionStore {
  /** Closed or dropped, unarchived tasks closed at or before `closedBy`, oldest first, at most `limit` (≤ 500). */
  dueToArchive(closedBy: string, limit: number): Promise<readonly { readonly id: string; readonly at: string }[]>;
  /** Archives ONE task if it is closed (or dropped) and not archived yet. */
  archiveCard(input: { readonly id: string; readonly at: string }): Promise<'archived' | 'already' | 'open' | 'gone'>;
  /** Archived tasks archived at or before `archivedBy` that still hold history rows, oldest first, at most `limit`. */
  dueToDelete(archivedBy: string, limit: number): Promise<readonly { readonly id: string; readonly at: string }[]>;
  /** Deletes up to `limit` history rows of one archived task in ONE transaction; the task row stays. */
  purgeEvents(input: { readonly id: string; readonly limit: number }): Promise<'gone' | 'not_archived' | number>;
  /**
   * Archives every unarchived step a ferret owns and drops its focus row, in ONE transaction; answers the steps archived.
   * A step is a private task; a public task and another ferret's steps are never touched.
   */
  archiveFerretSteps(input: { readonly ferret: string; readonly at: string }): Promise<number>;
  /** Un-archives a revived ferret's still-OPEN steps (closed ones stay archived); answers the steps given back. */
  reviveFerretSteps(input: { readonly ferret: string }): Promise<number>;
}
