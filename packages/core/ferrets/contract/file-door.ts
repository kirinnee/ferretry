import { type FencedPath, type RootHandle } from '@ferretry/kernel/contract';
import type { FerretFileDoor } from './ports/turns.port.ts';

/** An upload id as the daemon makes it: random, never taken from an app. */
const UPLOAD_ID = /^up_[0-9a-f]{32}$/u;
const ATTACHMENT_ID = /^att_[0-9a-f]{64}$/u;
/** The name a file is delivered under (`deliveredFilename`): plain characters only, never `.` or `..`. */
const FILE_NAME = /^[\w.-]{1,255}$/u;

/** The folder of a ferret's session folder where files above 32 MiB lie, and where unfinished uploads wait. */
export const LARGE_FILES_FOLDER = 'attachments/large';
export const UPLOADS_FOLDER = 'uploads';

/**
 * THE FERRET'S FILE DOOR over its own session folder (`root`: the ferret's `sessions` handle). Conversation never holds that
 * handle (it also reaches `environment.json`, the plaintext credential): it gets only these calls, each built here from
 * names checked here, so the only places they reach are `uploads/<upload id>` (an unfinished file, outside every folder an
 * agent may read, so a ferret never sees half a file and moving a ferret does not carry it; purging the ferret removes it
 * with its session folder) and `attachments/large/<attachment id>/<name>` (a finished file above 32 MiB).
 */
export function fileDoor(root: RootHandle, freeBytes: () => Promise<number | undefined>): FerretFileDoor {
  const pieces = (): NonNullable<RootHandle['pieces']> => {
    if (root.pieces === undefined) throw new Error('this computer cannot write files in pieces');
    return root.pieces;
  };
  const named = (relative: string): FencedPath => {
    const found = root.resolve(relative);
    if (!found.ok) throw new Error('that name is not one this folder takes');
    return found.value;
  };
  const part = (uploadId: string): FencedPath => {
    if (!UPLOAD_ID.test(uploadId)) throw new Error('that is not an upload id');
    return named(`${UPLOADS_FOLDER}/${uploadId}`);
  };
  const large = (id: string, name: string): FencedPath => {
    if (!ATTACHMENT_ID.test(id) || !FILE_NAME.test(name) || name === '.' || name === '..')
      throw new Error('that is not a stored file name');
    return named(`${LARGE_FILES_FOLDER}/${id}/${name}`);
  };
  return {
    freeBytes,
    begin: async uploadId => (await pieces().begin(part(uploadId))).outcome,
    write: async (uploadId, offset, bytes) => await pieces().write(part(uploadId), offset, bytes),
    held: async uploadId => await pieces().held(part(uploadId)),
    readPart: async (uploadId, offset, length) => await root.readBytes(part(uploadId), { offset, length }),
    finish: async (uploadId, id, name, expect) =>
      (await pieces().finish(part(uploadId), large(id, name), expect)).outcome,
    abandon: async uploadId => await pieces().abandon(part(uploadId)),
    sizeOf: async (id, name) => {
      const target = large(id, name);
      if ((await root.fileIdentity(target)) === undefined) return undefined;
      const tail = await root.readTail(target, 1);
      return tail.size;
    },
    readLarge: async (id, name, offset, length) => await root.readBytes(large(id, name), { offset, length }),
  };
}
