import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * An answer with files crosses three halves: the owner's answer is recorded by the real Asks service, its outbox is drained by the real
 * Asks job, and the real Mailbox types the one message. A fake Asks cannot prove that the machine, restarted between the answer and its
 * delivery, still delivers the answer once with its file. One exact file in Conversation's tests may mount Asks' real daemon half.
 */
export function answerFilesRealAsksExemption(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  return (
    target !== undefined &&
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-conversation' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/daemon/send-path.test.ts') &&
    target.name === '@ferretry/core-asks' &&
    edge.toArea === 'daemon' &&
    edge.specifier === '@ferretry/core-asks/daemon'
  );
}
