import type { LedgerRecord } from '../../../contract/index.ts';

/** Only the old Tracker's read view is passive. The durable Tail row and its public view retain their real state. */
export function trackerRows(rows: readonly LedgerRecord[]): readonly LedgerRecord[] {
  return rows.map(row => (row.owner === 'tail' && row.passive !== true ? { ...row, passive: true } : row));
}
