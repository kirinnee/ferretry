import type { FencedPath, HeldRoot, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { KIRO_CONFIG_FOLDER } from '../lib/environment.ts';
import { copySession, SESSION_MAX_ENTRIES, type SessionName, type SessionSource } from '../lib/session-copy.ts';

/**
 * Where a ferret's saved conversations were kept before `KIRO_HOME` became the `kiro` folder: Kiro ignored the old
 * `KIRO_HOME=<ferret>` (it contains HOME) and fell back to `$HOME/.kiro`, i.e. `<ferret>/home/.kiro`; a Kiro that did honour it
 * wrote `<ferret>/sessions`. Both are read ONLY to carry those sessions across.
 */
const EARLIER_SESSION_FOLDERS = ['home/.kiro/sessions', 'sessions'] as const;
/** Where a session is copied to before it is published: beside `sessions`, never inside it, so Kiro never lists a half copy. */
const STAGING = `${KIRO_CONFIG_FOLDER}/session-copies`;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** A refusal the kernel gives for a link, a changed folder or a fence (`RootError`, `FsError`): the name is left alone, never followed. */
const refused = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'RootError' || error.name === 'FsError');

/** A copy that cannot go on safely (a name was taken, or changed under it): this one session is left for the next launch. */
class Abandoned extends Error {}

/**
 * Carries the sessions a ferret saved under the OLD layout into the `kiro` home, so a recorded session still resumes (no fresh
 * replacement chat) after the layout moved. A COPY, never a move: the old folder stays until a person removes it, and a session
 * already at its new place is never touched, so it is safe on every launch and after a launch that died half way.
 *
 * NO LINK IS EVER FOLLOWED, at either end, and NOTHING IS EVER REMOVED OR MADE BY A PATH.
 * - The SOURCE is read through the kernel's held-folder walk (`RootHandle.pin`): the ferret's home is held open and every folder
 *   below it is opened from its parent's descriptor, so a link at any level is not entered.
 * - The DESTINATION is reached by two calls only, both descriptor-relative: an exclusive `publish` (it makes the stage's folders
 *   through the held, no-follow chain and refuses a link in every parent) writes each file into a stage with a NEW RANDOM name, and
 *   one `rename` (between the two parents' descriptors, refusing a link on the way at both ends, never replacing) moves the whole
 *   stage into place. No folder is made by a path walk and no path is looked at then acted on: the one look (which folder of the
 *   sessions place is still missing) only picks the SHAPE of the stage, and the rename refuses a name that changed since.
 * - Nothing is deleted, so a swapped folder can never turn a cleanup into a delete outside `kiro/`. A stage that could not be
 *   finished (the process died, a name changed under the move) stays under `session-copies`, where Kiro never looks; its name
 *   is never reused, so it can never be mistaken for a session. Declared GAP: such a leftover is not swept.
 */
export function sessionCarrier(
  limits: { readonly maxSessionEntries?: number; readonly stageName?: () => string } = {},
) {
  const maxEntries = limits.maxSessionEntries ?? SESSION_MAX_ENTRIES;
  const stageName = limits.stageName ?? (() => crypto.randomUUID());
  return async (home: RootHandle): Promise<void> => {
    const resolve = (relative: string): FencedPath => {
      const at = home.resolve(relative);
      if (!at.ok) throw new LaunchRefusal('The private Kiro home could not be placed');
      return at.value;
    };
    // A host that cannot hold a folder open carries nothing: it never falls back to a walk by name.
    const held: HeldRoot | undefined = await home.pin(resolve('')).catch((error: unknown) => {
      if (refused(error)) return undefined;
      throw error;
    });
    if (held === undefined) return;
    const source: SessionSource = {
      names: async folder => {
        const target = await held.open(folder, { wantDirectory: true });
        try {
          const listing = await target.list(maxEntries + 1);
          return listing.entries.map(
            (entry): SessionName => ({
              name: entry.name,
              kind: entry.type === 'dir' ? 'directory' : entry.type === 'file' ? 'file' : 'other',
            }),
          );
        } finally {
          await target.close();
        }
      },
      inspect: async (file, maxBytes) => {
        const target = await held.open(file);
        try {
          // More than one name for a file means it may be a file from anywhere: it is never read.
          if (target.metadata.type !== 'file' || target.metadata.links !== 1) return 'skipped';
          return target.metadata.size > maxBytes ? 'too_large' : 'carry';
        } finally {
          await target.close();
        }
      },
      read: async (file, maxBytes) => {
        const target = await held.open(file);
        try {
          if (target.metadata.type !== 'file' || target.metadata.links !== 1) return { outcome: 'skipped' };
          const bytes = await target.read(maxBytes);
          return bytes === undefined ? { outcome: 'too_large' } : { outcome: 'bytes', bytes };
        } finally {
          await target.close();
        }
      },
    };
    /** The plain-named folders of a folder; one that is absent, or is or sits below a link, has none. */
    const folders = async (folder: string): Promise<readonly string[]> => {
      try {
        return (await source.names(folder)).flatMap(entry =>
          entry.kind === 'directory' && PLAIN_NAME.test(entry.name) ? [entry.name] : [],
        );
      } catch (error) {
        if (refused(error)) return [];
        throw error;
      }
    };
    /**
     * How many of `parts` (`sessions`, the workspace, the session) already exist as folders, looked at without following a link: the
     * first one that does not exist is the piece the stage becomes. A link or a file on the way, or a session already there, is `Abandoned`.
     */
    const firstMissing = async (parts: readonly string[]): Promise<number> => {
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const found = await home.lstat(resolve(`${KIRO_CONFIG_FOLDER}/${parts.slice(0, depth).join('/')}`));
        if (found === undefined) return depth;
        if (found.kind !== 'directory') throw new Abandoned('a folder of the sessions place is a link or a file');
      }
      throw new Abandoned('the session is already in place');
    };
    const carry = async (from: string, workspace: string, session: string): Promise<void> => {
      const parts = ['sessions', workspace, session];
      const missing = await firstMissing(parts);
      // The stage IS the piece that is missing: it holds only the folders below that piece, so one move puts the whole thing in
      // place and no empty shell is left to clean up. The name is new, so a stage never meets an earlier one.
      const stage = `${STAGING}/${stageName()}`;
      if ((await home.lstat(resolve(stage))) !== undefined) throw new Abandoned('the stage name is taken');
      const inside = parts.slice(missing).join('/');
      const files = await copySession(
        source,
        from,
        async (relative, bytes) => {
          const at = inside === '' ? relative : `${inside}/${relative}`;
          const made = await home.publish(resolve(`${stage}/${at}`), bytes, { exclusive: true, mode: 0o600 });
          if (made.outcome !== 'published') throw new Abandoned('a staged name was taken');
        },
        maxEntries,
      );
      // A session that holds no file leaves nothing staged and nothing to publish.
      if (files === 0) return;
      await home.rename(resolve(stage), resolve(`${KIRO_CONFIG_FOLDER}/${parts.slice(0, missing).join('/')}`));
    };
    try {
      for (const earlier of EARLIER_SESSION_FOLDERS)
        for (const workspace of await folders(earlier))
          for (const session of await folders(`${earlier}/${workspace}`))
            try {
              await carry(`${earlier}/${workspace}/${session}`, workspace, session);
            } catch (error) {
              if (!(error instanceof Abandoned) && !refused(error)) throw error;
            }
    } finally {
      await held.close();
    }
  };
}
