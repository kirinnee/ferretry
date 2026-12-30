import type { ClaudeChannel, LedgerRecord, SendSenderKind } from '../../../contract/index.ts';

/**
 * The sender's launch-time rule follows the accepted row, never a claim made by the host. The channel names every daemon message Ferretry's, so
 * a guest's is typed.
 */
export function senderContext(
  row: LedgerRecord,
  claude?: Pick<ClaudeChannel, 'senderName'>,
): {
  readonly sender: SendSenderKind;
  readonly from?: string;
  readonly channel: boolean;
} {
  const sender =
    row.senderKind ?? (row.from !== undefined ? 'agent' : row.by?.kind === 'ferretry' ? 'daemon' : 'human');
  const from = claude?.senderName(
    {
      ...(row.from === undefined ? {} : { senderSessionId: row.from }),
      ...(sender === 'daemon' ? { notice: true } : {}),
    },
    row.fromName,
  );
  return {
    sender,
    channel:
      sender !== 'human' &&
      !(row.by?.kind === 'ferretry' && (row.by.feature === 'Warden' || row.by.feature === 'Guest')),
    ...(from === undefined ? {} : { from }),
  };
}

/** What a daemon's row is sent again as: a guest's stays a guest's (with its device's name), everything else is a notice. */
export const daemonFlags = (by: LedgerRecord['by']): { readonly guest: true } | { readonly notice: true } =>
  by?.kind === 'ferretry' && by.feature === 'Guest' ? { guest: true } : { notice: true };
