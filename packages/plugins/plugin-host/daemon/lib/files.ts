/**
 * A plugin's folder as the daemon reads it: a set of files, a hash over all of them, and the limits that keep a
 * folder reviewable. Pure: the bytes come from the folder adapter, the digest from the platform.
 */

/** Relative path (`/`-separated) to the file's bytes. */
export type FileSet = ReadonlyMap<string, Uint8Array>;

/** SHA-256 of some bytes; the platform's, injected so this file stays pure. */
export type Sha256 = (bytes: Uint8Array) => Promise<Uint8Array>;

/**
 * What a folder may hold. A plugin the owner must READ before the first yes is small by nature; past these the folder is
 * refused with a sentence rather than read in part (a partial read would hash something other than what runs).
 */
export const FOLDER_LIMITS = { files: 200, fileBytes: 1024 * 1024, totalBytes: 8 * 1024 * 1024 } as const;

/**
 * The most lines all the text of a folder may hold. The owner reads every changed line, and the daemon makes the diff on its
 * main loop, so the folder is refused past this rather than diffed slowly: 50 000 lines is far past anything read at a yes.
 */
export const MAX_FOLDER_LINES = 50_000;

/** The most a built client bundle may be: past it the build is killed and the half does not build. */
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

/** Folders never read: dependencies and version control are not the plugin's own source. */
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['node_modules', '.git']);

/**
 * Files that are written FROM the plugin, never part of it: the listing the daemon generates from `manifest.ts`. Left out
 * of the hash, so generating it never makes a plugin look changed.
 */
const GENERATED_FILES: ReadonlySet<string> = new Set(['plugin.yaml']);

const encoder = new TextEncoder();

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The files that count: everything but the generated listing, in path order. */
export function countedPaths(files: FileSet): readonly string[] {
  return [...files.keys()].filter(path => !GENERATED_FILES.has(path)).sort();
}

/**
 * The content address of a folder: SHA-256 over `path NUL length NUL bytes NUL` for every counted file in path order. The
 * length frames the bytes, so no two different folders can spell the same stream.
 */
export async function contentHash(files: FileSet, sha256: Sha256): Promise<string> {
  const chunks: Uint8Array[] = [];
  for (const path of countedPaths(files)) {
    const bytes = files.get(path) as Uint8Array;
    chunks.push(encoder.encode(`${path}\0${String(bytes.length)}\0`), bytes, encoder.encode('\0'));
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const joined = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return toHex(await sha256(joined));
}

/** Why a folder is too big to review, or `undefined` when it fits. */
export function overLimit(count: number, largest: number, total: number): string | undefined {
  if (count > FOLDER_LIMITS.files) return `the folder holds more than ${String(FOLDER_LIMITS.files)} files`;
  if (largest > FOLDER_LIMITS.fileBytes) return `a file is larger than ${String(FOLDER_LIMITS.fileBytes / 1024)} KiB`;
  if (total > FOLDER_LIMITS.totalBytes)
    return `the folder is larger than ${String(FOLDER_LIMITS.totalBytes / (1024 * 1024))} MiB`;
  return undefined;
}

/** A path inside a folder: plain segments only, never absolute, never `..`. */
export function plainRelativePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\0') || path.includes('\\')) return false;
  return path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

const strict = new TextDecoder('utf-8', { fatal: true });

/** The text of some bytes, or `undefined` when they are not valid UTF-8. */
export function utf8Text(bytes: Uint8Array): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * The files Bun may load AS CODE: source, JSON and TOML (a `.json` imported `with { type: 'ts' }` runs as code). One fact: the
 * build check refuses anything else loaded as code, and the source checks hold every one of these to the same readable
 * shape (a capped line, advice). Case-insensitive: `A.TS` is a TypeScript file to Bun.
 */
export const CODE_INPUT = /\.(?:[cm]?[jt]sx?|json|toml)$/iu;
