/** Files of any size: upload in pieces, the list of a ferret's files, and a range read (docs/files.md). */
import { route } from '@ferretry/kernel/manifest';
import { ATTACHMENT_ADDED_AUDIT } from '../../contract/index.ts';
import { FERRET, FLEET_USE, fragment, READ, SECRETS } from '../kit.ts';

/**
 * Rights are exactly today's: whoever may add a file may use the upload routes; whoever may read one may list and read. Written out
 * here and not spread from the kit: `no-unbounded` reads a write route's repeat mark in this file alone.
 */
const UPLOAD = { minimum: 'operator', caller: 'any', noStore: true, guard: 'secrets' } as const;
const STEP = {
  ...UPLOAD,
  audit: { skip: 'one step of an upload: the audit record is written once, at the finish' },
} as const;

export default fragment({
  routes: [
    route('POST /v1/ferrets/:ferretId/attachments/uploads', {
      ...STEP,
      naturallyIdempotent: 'the same name, size and first piece finds the upload it began',
    }),
    route('GET /v1/ferrets/:ferretId/attachments/uploads/:uploadId', { ...FERRET, ...READ, ...SECRETS }),
    route('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces', {
      ...STEP,
      naturallyIdempotent: 'a piece sent twice, or at a place already held, changes nothing',
    }),
    route('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish', {
      ...UPLOAD,
      audit: { record: ATTACHMENT_ADDED_AUDIT },
      naturallyIdempotent: 'a finished upload answers its file again',
    }),
    route('DELETE /v1/ferrets/:ferretId/attachments/uploads/:uploadId', {
      ...STEP,
      naturallyIdempotent: 'cancelling what is gone is not an error',
    }),
    route('GET /v1/ferrets/:ferretId/attachments', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
    route('GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes', {
      ...FERRET,
      ...FLEET_USE,
      ...READ,
      guard: { none: 'a file the person sent, served as raw bytes the way it was sent: masking would change the file' },
    }),
  ],
});
