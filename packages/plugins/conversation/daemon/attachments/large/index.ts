import type { StatePort } from '@ferretry/kernel/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import type { AttachmentStore } from '../lib/ferret-attachments.ts';
import { type DayMarkStore, RelayPace } from './pace.ts';
import { RELAY_DAY_STATE } from '../../../contract/index.ts';
import { beginRoute, cancelRoute, finishRoute, howRoute, listRoute, pieceRoute, readRoute } from './routes.ts';
import { Uploads } from './uploads.ts';

export interface LargeFileNeeds {
  readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'remove'>;
  readonly clock: Pick<Clock, 'nowMs' | 'every'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'turns'>;
  readonly store: AttachmentStore;
}

/** The day's mark is one small state file: written seldom, always ahead of the count. A file that is there and cannot be read says so. */
const dayMarks = (state: LargeFileNeeds['state']): DayMarkStore => ({
  read: async () => {
    const read = await state.read(RELAY_DAY_STATE);
    if (!read.ok) return 'unreadable';
    return read.value === undefined ? undefined : { day: read.value.day, mark: read.value.mark };
  },
  write: async value => {
    const saved = await state.write(RELAY_DAY_STATE, { format: 1, ...value });
    if (!saved.ok) throw new Error('the relay day mark could not be written');
  },
});

/** How often unfinished uploads with no piece for 24 hours are looked for. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;

/**
 * Files of any size: the upload door (begin, piece, how far, finish, cancel), the list of a ferret's files and the range
 * read. One pace for ALL files of ALL devices together (`RelayPace`). The routes are the plugin's own and sit beside the
 * four of today's attachments, which stay as they are.
 */
export function buildLargeFiles(needs: LargeFileNeeds) {
  const uploads = new Uploads({
    state: needs.state,
    doorOf: async ferret => {
      if ((await needs.ferrets.get(ferret as FerretId)) === undefined) return undefined;
      return await (await needs.ferrets.turns?.(ferret as FerretId))?.fileDoor?.();
    },
    store: needs.store,
    nowMs: () => needs.clock.nowMs(),
    randomHex: () => crypto.randomUUID().replaceAll('-', ''),
    pace: new RelayPace(() => needs.clock.nowMs(), dayMarks(needs.state)),
    ferretExists: async ferret => (await needs.ferrets.get(ferret as FerretId)) !== undefined,
    later: (ms, run) => void setTimeout(run, ms).unref?.(),
  });
  void uploads.resume().catch(() => undefined);
  const stopSweep = needs.clock.every(milliseconds(SWEEP_EVERY_MS), () => void uploads.sweep().catch(() => undefined));
  return {
    uploads,
    routes: {
      'POST /v1/ferrets/:ferretId/attachments/uploads': beginRoute(uploads),
      'GET /v1/ferrets/:ferretId/attachments/uploads/:uploadId': howRoute(uploads),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces': pieceRoute(uploads),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish': finishRoute(uploads),
      'DELETE /v1/ferrets/:ferretId/attachments/uploads/:uploadId': cancelRoute(uploads),
      'GET /v1/ferrets/:ferretId/attachments': listRoute(uploads),
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes': readRoute(uploads),
    },
    stop: stopSweep,
  } as const;
}
