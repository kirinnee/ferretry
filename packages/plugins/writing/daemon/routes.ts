import { ApiError } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { WRITING_CONFLICT_CODE, WritingEndpoints } from '../contract/index.ts';
import type { PromptStore } from './lib/prompt-store.ts';

/** The route handlers, keyed by the manifest's route keys. */
export function writingRoutes(store: PromptStore) {
  return serveEndpoints(WritingEndpoints, {
    read: async () => await store.document(),
    // Gate admits only a person's act, as declared by the manifest.
    write: async ({ body }) => {
      const written = await store.write(body.text, body.etag);
      if (written.kind === 'conflict')
        throw new ApiError(409, 'writing.yaml changed while you were editing it; read it again', WRITING_CONFLICT_CODE);
      if (written.kind === 'refused')
        throw new ApiError(400, `writing.yaml was not changed: ${written.why}`, 'invalid_request');
      // Running ferrets are told by the FILE's watcher (daemon/index.ts), not here: every edit path reaches them alike,
      // and a HELD edit (the old prompt still in effect, the answer carries `held`) tells nobody until it is confirmed.
      return { ...written.document, inEffect: written.kind === 'written' };
    },
  });
}
