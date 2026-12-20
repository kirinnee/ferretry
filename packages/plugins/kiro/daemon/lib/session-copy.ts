import { LaunchRefusal } from '@ferretry/core-ferrets/contract';

/** The most names one carried session may hold, and the longest file it may carry: past either the carry stops and throws. */
export const SESSION_MAX_ENTRIES = 10_000;
const SESSION_MAX_FILE_BYTES = 256 * 1024 * 1024;

/** One name in a folder of a saved session. Anything that is neither a folder nor a regular file (a link included) is `other`. */
export interface SessionName {
  readonly name: string;
  readonly kind: 'directory' | 'file' | 'other';
}

/** What reading one file of a saved session came to: its bytes, a refusal to carry it, or that it is past the size cap. */
export type SessionFile =
  | { readonly outcome: 'bytes'; readonly bytes: Uint8Array }
  | { readonly outcome: 'skipped' }
  | { readonly outcome: 'too_large' };

/** What looking at one file (without reading it) says: carry it, leave it behind, or that it is past the size cap. */
export type SessionInspection = 'carry' | 'skipped' | 'too_large';

/**
 * Where a saved session is read from. The adapter behind it walks DOWN from one held folder and follows no link at any step, so
 * a name that is a link (or sits below one) is never a `directory` or a `file` here, and a file with a second name is `skipped`.
 */
export interface SessionSource {
  names(folder: string): Promise<readonly SessionName[]>;
  /** Looks at a file without reading it: the size cap and the second-name rule, so a refusal comes before anything is staged. */
  inspect(file: string, maxBytes: number): Promise<SessionInspection>;
  read(file: string, maxBytes: number): Promise<SessionFile>;
}

/**
 * Walks ONE saved session in two passes and hands every regular file to `put` under its path relative to the session (a link or any
 * other leaf is never offered, so nothing outside the session can enter the copy). The FIRST pass only looks (names, counts, sizes), so
 * a session that is too large or holds too many names stops BEFORE anything is staged and leaves nothing behind. Answers how many
 * files were put: a session that holds none leaves nothing to publish.
 */
export async function copySession(
  source: SessionSource,
  from: string,
  put: (relative: string, bytes: Uint8Array) => Promise<void>,
  maxEntries: number = SESSION_MAX_ENTRIES,
): Promise<number> {
  let walked = 0;
  const carry: { readonly file: string; readonly relative: string }[] = [];
  const walk = async (folder: string, relative: string): Promise<void> => {
    for (const entry of await source.names(folder)) {
      if (++walked > maxEntries) throw new LaunchRefusal('A saved Kiro session holds too many files to carry');
      const next = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.kind === 'directory') await walk(`${folder}/${entry.name}`, next);
      else if (entry.kind === 'file') {
        const file = `${folder}/${entry.name}`;
        const verdict = await source.inspect(file, SESSION_MAX_FILE_BYTES);
        if (verdict === 'too_large') throw new LaunchRefusal('A saved Kiro session file is too large to carry');
        if (verdict === 'carry') carry.push({ file, relative: next });
      }
    }
  };
  await walk(from, '');
  let files = 0;
  for (const { file, relative } of carry) {
    const read = await source.read(file, SESSION_MAX_FILE_BYTES);
    if (read.outcome === 'too_large') throw new LaunchRefusal('A saved Kiro session file is too large to carry');
    if (read.outcome === 'bytes') {
      await put(relative, read.bytes);
      files += 1;
    }
  }
  return files;
}
