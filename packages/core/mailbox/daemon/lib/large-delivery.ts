import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AttachmentSource } from '../../contract/host.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';
import { type DeliveredAttachment, deliveredFilename } from './attachments-delivery.ts';

/**
 * FILES ABOVE 32 MiB ARE NOT COPIED. A stored file that says it is large already lies once, in the ferret's own
 * `attachments/large/<id>/<name>`: the agent is handed that path as it is, proved through the folder's no-link scope, and
 * nothing is read or written. The rest of the ids go the ordinary way (a copy of the stored original under the file's own name).
 */
export async function splitLarge(
  source: AttachmentSource,
  ferrets: Pick<FerretsApi, 'turns'>,
  ferret: string,
  ids: readonly string[],
): Promise<{ readonly delivered: readonly DeliveredAttachment[]; readonly rest: readonly string[] }> {
  const delivered: DeliveredAttachment[] = [];
  const rest: string[] = [];
  for (const id of ids) {
    const found = await source.lookup(ferret, id).catch(() => undefined);
    if (found?.large !== true) {
      rest.push(id);
      continue;
    }
    const turns = await ferrets.turns?.(ferret as FerretId);
    const path = await turns?.attachmentFile?.(id, deliveredFilename(found.filename));
    if (path === undefined)
      throw new SessionSendError(
        'invalid',
        'an attached file could not be handed to the agent: it is not on this computer any more',
      );
    delivered.push({ path, mime: found.mime });
  }
  return { delivered, rest };
}
