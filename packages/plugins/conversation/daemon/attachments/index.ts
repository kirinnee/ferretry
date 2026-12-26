import type { Clock, StatePort, WorkersPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { decryptPdfInMemory } from './adapters/decrypt-pdf.ts';
import { StateAttachmentOriginals } from './adapters/originals.ts';
import { AttachmentStore, ferretScopedAttachments } from './lib/ferret-attachments.ts';
import { buildLargeFiles } from './large/index.ts';
import { carrierOf, countAndHold } from './large/routes.ts';
import { type CountRequest, downloadRoute, lockRoute, unlockRoute, uploadRoute } from './routes.ts';
export * from './lib/index.ts';

export interface AttachmentsNeeds {
  readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'remove'>;
  readonly workers: Pick<WorkersPort, 'start'>;
  readonly clock: Pick<Clock, 'now' | 'nowMs' | 'after' | 'every'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'turns'>;
}

/** The attachments: the store (durable originals, process-local plaintext), its four routes and the release of a ferret's plaintext. */
export function buildAttachments(needs: AttachmentsNeeds) {
  const store = new AttachmentStore({
    originals: new StateAttachmentOriginals(needs.state),
    decrypt: (encrypted, password) => decryptPdfInMemory(needs, encrypted, password),
    now: () => new Date(needs.clock.nowMs()),
    scheduleEviction: (delayMs, evict) => {
      needs.clock.after(milliseconds(delayMs), evict);
    },
  });
  const scoped = ferretScopedAttachments(
    store,
    async ferret => (await needs.ferrets.get(ferret as FerretId)) !== undefined,
  );
  const large = buildLargeFiles({ state: needs.state, clock: needs.clock, ferrets: needs.ferrets, store });
  const hold = countAndHold(
    large.uploads,
    async ms => await new Promise<void>(done => needs.clock.after(milliseconds(ms), () => done())),
  );
  const counted: CountRequest = async (request, size) => await hold(carrierOf(request.arrival), size);
  return {
    store,
    scoped,
    routes: {
      ...large.routes,
      'POST /v1/ferrets/:ferretId/attachments': uploadRoute(scoped, counted),
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId': downloadRoute(scoped, counted),
      'POST /v1/ferrets/:ferretId/attachments/:attachmentId/unlock': unlockRoute(scoped),
      'DELETE /v1/ferrets/:ferretId/attachments/:attachmentId/unlock': lockRoute(scoped),
    },
    /** Zeroes and forgets every plaintext a ferret holds: called when it stops or is gone. */
    release: (ferret: string): void => store.releaseFerret(ferret),
    stop: large.stop,
    /** How many large files (above 32 MiB) a ferret holds, and their bytes: a fork copies none of them. */
    larges: async (ferret: string): Promise<{ readonly count: number; readonly bytes: number }> => {
      await scoped.exists(ferret);
      const files = (await large.uploads.list(ferret)).filter(file => file.large);
      return { count: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) };
    },
    /** Every stored file of a ferret (small and large), by metadata only. */
    list: async (ferret: string) => {
      await scoped.exists(ferret);
      return await large.uploads.list(ferret);
    },
    /** One file's facts by id, large ones included (`large: true`): the send hands those over by path, never by a copy. */
    lookup: async (ferret: string, id: string) => {
      await scoped.exists(ferret);
      return await large.uploads.lookup(ferret, id);
    },
  } as const;
}
