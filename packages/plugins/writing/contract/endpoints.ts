import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { WritingDocumentSchema, WritingSavedSchema, WritingWriteSchema } from './wire.ts';

/** The writing prompt's JSON routes; writes retain their existing 80 KiB transport bound. */
export const WritingEndpoints = endpoints({
  read: endpoint('GET /v1/writing', { response: WritingDocumentSchema }),
  write: endpoint('PUT /v1/writing', {
    request: WritingWriteSchema,
    maxBytes: 80 * 1024,
    response: WritingSavedSchema,
  }),
});
