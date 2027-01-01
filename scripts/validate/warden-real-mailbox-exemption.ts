import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Warden reads from Mailbox's answer whether a lead has its word. What the real Mailbox answers about a
 * letter that was typed and not proven is a refusal, and a stand-in that answered kindly once hid a fault. So one support file of the Warden
 * may build the daemon halves of Mailbox and of Conversation, by these two files and nothing else.
 */
export function wardenRealMailboxExemption(edge: ImportEdge): boolean {
  const target =
    edge.toPkg?.name === '@ferretry/core-mailbox' || edge.toPkg?.name === '@ferretry/plugin-conversation'
      ? resolve(edge.toPkg.dir, 'daemon/index.ts')
      : undefined;
  return (
    target !== undefined &&
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from.endsWith('packages/plugins/warden/tests/support/real-mailbox.ts') &&
    resolve(dirname(edge.from), edge.specifier) === target
  );
}
