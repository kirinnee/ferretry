/**
 * THE FILES OF A FERRET THAT A TEXT SHOWS (a picture, a sound, a film, a PDF), read AS THE READER: single-sourced here because the chat, a task's page, a topic
 * and an item of the agenda must show the same file alike, and none of them may import another's app half.
 *
 * It takes the same route and the same proof an `@file` press takes: the written `@path` is made folder-relative exactly as `codeReferenceRelativePath` makes
 * it for a reference (folder-relative, `./`-relative, or absolute INSIDE the ferret's folder), and the bytes come from the filesystem route's bounded
 * read, through the plugin's own client. The daemon's grant check decides it (`docs/grants.md`, `filesystem` _use_); nothing here widens or
 * bypasses that.
 *
 * Every outcome is one of a closed set. A 403 is `denied`: this reader's grants refuse it. A file the daemon declines to serve is `not-served` WITH THE RULE
 * that refused it (the ignore file, line and pattern; a Git failure; the denied name; a link out of the folder), because "not served: gitignored, a
 * secret, or outside the folder" left a ferret's own freshly written picture with no way to find out which.
 *
 * `media` reads the ferret's MEDIA folder (`FY_MEDIA_DIR`) through the same route with `scope=media`: the daemon names the folder, this never does.
 */
import { z } from 'zod';
import { codeReferenceRelativePath, type FileProofClient } from './file-reference.ts';
import { MAX_MEDIA_BYTES, MEDIA_CHUNK_BYTES } from './media-bytes.ts';

/** Where the path is read from: the ferret's working tree, or its media folder (`media:`). */
export type FerretFileFolder = 'workspace' | 'media';

/** What a read can answer. A path goes in, bytes or a refusal come out: no connection, address, token or id crosses it. */
export type FerretFileRead =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | {
      readonly ok: false;
      readonly reason: 'missing' | 'denied' | 'not-served' | 'too-large' | 'unavailable';
      /** WHICH rule refused it, in the daemon's words: said to the reader, never folded away. */
      readonly rule?: string;
    };

export type FerretFileReader = (
  path: string,
  signal: AbortSignal,
  folder?: FerretFileFolder,
) => Promise<FerretFileRead>;

/** The one file read, as the filesystem route answers it (`GET /v1/ferrets/:ferretId/fs/file?format=base64`); an unknown field is ignored. */
const FsFileSchema = z.looseObject({
  base64: z.string().optional(),
  denied: z.boolean().optional(),
  ignored: z.boolean().optional(),
  reason: z.string().optional(),
  /** Set when the daemon masked private values in the bytes: they are NOT the file. */
  redacted: z.boolean().optional(),
  rule: z.string().optional(),
  size: z.number().optional(),
  tooLarge: z.boolean().optional(),
});

/** Decoded into an ordinary ArrayBuffer: a renderer must never smuggle a shared buffer to Blob. */
const bytesFromBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/** What one refused (or failed) call means to the reader. Rethrows an abort: that is the caller leaving, not a refusal. */
const refusalOf = (error: unknown): FerretFileRead => {
  if (isAbort(error)) throw error;
  // The shell's refusal, read by its shape: a contract imports no app.
  const { status, code } = (error ?? {}) as { readonly status?: unknown; readonly code?: unknown };
  if (status === 403) {
    // A path refusal names its rule; anything else at 403 is this reader's grants.
    const rule = PATH_REFUSALS[String(code)];
    return rule === undefined ? { ok: false, reason: 'denied' } : { ok: false, reason: 'not-served', rule };
  }
  if (status === 404) return { ok: false, reason: 'missing' };
  if (status === 413) return { ok: false, reason: 'too-large' };
  return { ok: false, reason: 'unavailable' };
};

/**
 * A media-folder file the JSON read called too large, read in ranges from the streamed route
 * (`GET /v1/ferrets/:ferretId/fs/media`, docs/fy-render.md rule 11): each call asks for the next `bytes=a-b` of at most
 * `MEDIA_CHUNK_BYTES` (the daemon's own piece), and the pieces are put back together in one buffer of the size the JSON read reported. The daemon
 * may answer with less than was asked (it clamps a range to what one session carries), so the loop goes on from where
 * the bytes stop; a piece that is empty, runs past the size, or is not bytes ends it as `unavailable` — never a
 * short file shown as the whole one. The same grant, gates and bare-name rule as every other read decide each piece.
 */
const readMediaRanges = async (
  client: FileProofClient,
  ferretId: string,
  name: string,
  size: number,
  signal: AbortSignal,
): Promise<FerretFileRead> => {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  let have = 0;
  try {
    while (have < size) {
      signal.throwIfAborted();
      const last = Math.min(have + MEDIA_CHUNK_BYTES, size) - 1;
      const piece = await client.call<unknown>('GET /v1/ferrets/:ferretId/fs/media', {
        headers: { range: `bytes=${have}-${last}` },
        params: { ferretId },
        query: { name },
        signal,
      });
      signal.throwIfAborted();
      if (!(piece instanceof Uint8Array) || piece.byteLength === 0 || have + piece.byteLength > size)
        return { ok: false, reason: 'unavailable' };
      bytes.set(piece, have);
      have += piece.byteLength;
    }
  } catch (error) {
    return refusalOf(error);
  }
  return { bytes, ok: true };
};

/** The daemon's own words for a 403 that is about the path rather than about this reader. */
const PATH_REFUSALS: Readonly<Record<string, string>> = {
  denied: 'the protected-secrets list refuses this name',
  escapes_root: 'it resolves outside the session folder (a link pointing out of it)',
  holds_secret: 'it holds a private value',
  ignored: 'Git ignores it',
};

/** The same sentence the files feature shows for a masked file. */
const MASKED_RULE = 'private values masked — this is not the file';

export const readFerretFile = async (
  client: FileProofClient,
  ferretId: string,
  path: string,
  cwd: string | undefined,
  signal: AbortSignal,
  folder: FerretFileFolder = 'workspace',
): Promise<FerretFileRead> => {
  // A media-folder path is already relative to that folder; a workspace one is made session-relative
  // exactly as an `@file` reference is.
  const relative = folder === 'media' ? path : codeReferenceRelativePath(path, cwd);
  if (relative === null) return { ok: false, reason: 'missing' };
  let file: z.infer<typeof FsFileSchema>;
  try {
    signal.throwIfAborted();
    const answer = await client.call('GET /v1/ferrets/:ferretId/fs/file', {
      params: { ferretId },
      query:
        folder === 'media'
          ? { path: relative, format: 'base64', scope: 'media' }
          : { path: relative, format: 'base64' },
    });
    signal.throwIfAborted();
    const parsed = FsFileSchema.safeParse(answer);
    if (!parsed.success) return { ok: false, reason: 'unavailable' };
    file = parsed.data;
  } catch (error) {
    return refusalOf(error);
  }
  if (file.denied === true || file.ignored === true || file.reason !== undefined)
    return { ok: false, reason: 'not-served', ...(file.rule === undefined ? {} : { rule: file.rule }) };
  // Masked bytes are not the file: never show them as it, and never offer them to open or download (a PDF row would).
  if (file.redacted === true) return { ok: false, reason: 'not-served', rule: MASKED_RULE };
  if (file.tooLarge === true) {
    // Only the media folder has a streamed route; a working-tree file keeps its mebibyte.
    const { size } = file;
    if (folder !== 'media' || size === undefined || size > MAX_MEDIA_BYTES) return { ok: false, reason: 'too-large' };
    return await readMediaRanges(client, ferretId, relative, size, signal);
  }
  if (file.base64 === undefined) return { ok: false, reason: 'unavailable' };
  try {
    return { bytes: bytesFromBase64(file.base64), ok: true };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
};

/** A file as a text names it. */
interface ShownFile {
  readonly folder: FerretFileFolder;
  readonly path: string;
}

type Refusal = Extract<FerretFileRead, { readonly ok: false }>;

/** Why a file is not shown, in one short sentence: the reader stands before an empty place, and the ferret that wrote the file has to find out too. */
function refusedWords({ folder, path }: ShownFile, { reason, rule }: Refusal): string {
  const where = folder === 'media' ? "this ferret's media folder" : "this ferret's folder";
  switch (reason) {
    case 'missing':
      return `${path} was not found in ${where}`;
    case 'denied':
      return `this device may not read ${where}`;
    case 'not-served':
      return `${path} is not served${rule === undefined ? '' : `: ${rule}`}`;
    case 'too-large':
      return `${path} is too large to show`;
    case 'unavailable':
      return `${where} could not be read just now`;
  }
}

/** What a page lends for the files of its ferret (`ReferenceSurface.media`): the one reader, with a refusal as words. */
export interface FerretMedia {
  readonly read: (
    file: ShownFile,
    signal: AbortSignal,
  ) => Promise<{ readonly bytes: Uint8Array<ArrayBuffer> } | { readonly refused: string }>;
}

export const ferretMedia = (read: FerretFileReader): FerretMedia => ({
  read: async (file, signal) => {
    const answer = await read(file.path, signal, file.folder);
    return answer.ok ? { bytes: answer.bytes } : { refused: refusedWords(file, answer) };
  },
});

const held = new WeakMap<object, Map<string, FerretMedia>>();

/**
 * The same, ONE object for a client, a ferret and its folder: a page builds its surface again on every word it learns of its fleet, and a picture must not be
 * read again for that. `cwd` as a function is asked for a path from the root of the disk alone (`@/work/bed.png`): no other needs it.
 */
export const heldFerretMedia = (
  client: FileProofClient,
  ferret: string,
  cwd: string | undefined | (() => Promise<string | undefined>),
): FerretMedia => {
  const own = held.get(client) ?? new Map<string, FerretMedia>();
  held.set(client, own);
  const key = JSON.stringify([ferret, typeof cwd === 'function' ? true : cwd]);
  const known = own.get(key);
  if (known !== undefined) return known;
  const made = ferretMedia(async (path, signal, folder) => {
    const root = typeof cwd !== 'function' ? cwd : path.startsWith('/') && folder !== 'media' ? await cwd() : undefined;
    return await readFerretFile(client, ferret, path, root, signal, folder);
  });
  own.set(key, made);
  return made;
};
