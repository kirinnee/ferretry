import type { SendRecord } from '../../contract/stores.ts';

/** The ledger IS the passive inbox: acceptance and its delivery receipt are one durable append, with no harness act. */
export function passiveReceipt(sendId: string, message: string, at: string): SendRecord {
  return {
    sendId,
    message,
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'direct',
    passive: true,
    fate: 'delivered',
    fateAt: at,
    senderKind: 'daemon',
    by: { kind: 'ferretry', feature: 'Warden' },
  };
}

/** Read only by an independently requested send. Its own accepted row durably remembers which notices it carries. */
export function passiveText(text: string, rows: readonly SendRecord[]): { text: string; notices: string[] } {
  const carried = new Set(
    rows.filter(row => row.fate !== 'withdrawn' && row.fate !== 'cancelled').flatMap(row => row.passiveNotices ?? []),
  );
  const pending = rows.filter(row => row.passive === true && row.fate === 'delivered' && !carried.has(row.sendId));
  return {
    text:
      pending.length === 0
        ? text
        : `${text}\n\nPassive Warden notices (recorded earlier; no turn was started for these):\n\n${pending.map(row => row.message).join('\n\n')}`,
    notices: pending.map(row => row.sendId),
  };
}
