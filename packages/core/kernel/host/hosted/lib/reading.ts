import { z } from 'zod';
import { TREE_GIT_READS } from '../../../contract/index.ts';
import type { Manifest } from '../../../manifest/types.ts';

/** The environment name the places of {@link ReadingPlaces} travel in, as JSON (never the command line, which every user can read). */
export const READING_ENVIRONMENT = 'FYD_HOSTED_READING';
/** The same name as the program's environment holds it. */
export const READING_NAME = 'READING';

const placesSchema = z.strictObject({
  plugin: z.string().min(1),
  home: z.string().startsWith('/'),
  ownerHome: z.string().startsWith('/'),
  worktrees: z.string().startsWith('/'),
  scratch: z.string().startsWith('/').optional(),
  privateFiles: z.array(z.string().min(1)),
});

/**
 * What a hosted process must know to judge a folder exactly as the daemon does: where Ferretry's own folders are, whose
 * home it is, and every plugin's private places. Names only, no secret.
 */
export type ReadingPlaces = z.infer<typeof placesSchema>;

/**
 * Whether the owner's manifest already allows it, in the daemon, everything its process gets for reading: the `imports`
 * root and exactly the Git reads of a file list. A process never gets more than its owner has.
 */
export function mayRead(manifest: Pick<Manifest, 'permissions'>): boolean {
  const { roots, spawn, readOnlySpawn } = manifest.permissions ?? {};
  return (
    roots?.includes('imports') === true &&
    spawn?.includes('git') === true &&
    TREE_GIT_READS.every(read => readOnlySpawn?.some(allowed => Bun.deepEquals(allowed, read)) === true)
  );
}

/** A process that reads named folders has no ferret's work folder: its `roots` hold `imports` alone, so nobody asks for one. */
export const noWorkFolders = (): undefined => undefined;

export const encodePlaces = (places: ReadingPlaces): string => JSON.stringify(places);

/** The places the daemon named, or nothing: a process that was told none, or cannot read them, reads no folder at all. */
export function decodePlaces(text: string | undefined): ReadingPlaces | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = placesSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
