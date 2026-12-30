import {
  type FerretHarness,
  type FerretTailView,
  isGuestMessage,
  type TailSendAccess,
} from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { ClaudeChannel, LedgerRecord } from '../../../contract/index.ts';
import { readDeliveryChannel } from './admission-channel.ts';
import { senderContext } from './sender-context.ts';

/** A constant admission policy. The executor rechecks the running process and sender before any physical work. */
export async function nativeAdmission(input: {
  readonly ferret: string;
  readonly row: LedgerRecord;
  readonly harness: Pick<FerretHarness, 'deliveryChannel' | 'processIdentity'> | undefined;
  readonly view: FerretTailView | undefined;
  readonly port: TailSendAccess | undefined;
  readonly claude?: Pick<ClaudeChannel, 'connected'>;
  readonly clock: Pick<Clock, 'after'>;
}): Promise<'mcp-channel' | 'app-server' | undefined> {
  const { ferret, row, harness, view, port, claude, clock } = input;
  if (row.path === 'revive' || row.passive === true || row.held === true) return undefined;
  // A native road carries the words themselves; a guest's go by the file road alone.
  if (isGuestMessage(row.message)) return undefined;
  if (view === undefined || port?.up() !== true || harness?.processIdentity === undefined) return undefined;
  // Capability is different from a failed identity read. A temporarily unreadable process remains prepared until its
  // identity can be read; admission never calls that read or converts the same accepted send to the other owner.
  if (row.path === 'channel')
    return claude?.connected(ferret) === true && senderContext(row).channel ? 'mcp-channel' : undefined;
  return (await readDeliveryChannel(harness, clock)) === 'app-server' ? 'app-server' : undefined;
}
