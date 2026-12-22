import type { QueueAuthor } from '../../../contract/index.ts';

/** Internal queue lineage; ordinary requests retain their existing author path. */
export function retryFields(request: { readonly retryOf?: string | undefined; readonly by?: QueueAuthor | undefined }) {
  return request.retryOf === undefined
    ? {}
    : {
        retryOf: request.retryOf,
        ...(request.by === undefined ? {} : { by: request.by }),
      };
}
