import type { ClaudeChannel, LedgerRecord, SendSenderKind } from '../../../contract/index.ts';

/** The sender's launch-time rule follows the accepted row, never a claim made by the host. */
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
    channel: sender !== 'human' && !(row.by?.kind === 'ferretry' && row.by.feature === 'Warden'),
    ...(from === undefined ? {} : { from }),
  };
}
