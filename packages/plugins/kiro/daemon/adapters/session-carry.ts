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
const SESSIONS = `${KIRO_CONFIG_FOLDER}/sessions`;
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
 * already at its new place is never touched, so it is safe on every launch and after a launch that died half way (the next one
 * copies only what is still missing).
 *
 * NO LINK IS EVER FOLLOWED, at either end. The SOURCE is read through the kernel's held-folder walk (`RootHandle.pin`): the ferret's
 * home is held open and every folder below it is opened from its parent's descriptor, so a link at any level (the old `sessions`
 * folder, a workspace, a session, a nested folder or a file) is not entered. The DESTINATION is written only by an exclusive
 * `publish` (a literal descent that refuses a link in every parent) and a `rename` (which refuses a link on the way at both
 * ends); the staging leftover is removed only after its parent is proved to be the literal path, and the leaf itself is never
 * followed. A name that is a link or that changed under the walk leaves that session uncopied; nothing outside it is read or written.
 */
export function sessionCarrier(limits: { readonly maxSessionEntries?: number } = {}) {
  const maxEntries = limits.maxSessionEntries ?? SESSION_MAX_ENTRIES;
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
      read: async (file, maxBytes) => {
        const target = await held.open(file);
        try {
          // More than one name for a file means it may be a file from anywhere: it is never read.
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
     * Makes each folder of `relative`, top down, looking at every name FIRST without following it: one that is a link or a file is
     * never entered, so a folder is made only below a folder that is itself a plain folder (the move that follows refuses a link on the way again).
     */
    const folderBelow = async (relative: string): Promise<void> => {
      let at = '';
      for (const part of relative.split('/')) {
        at = at === '' ? part : `${at}/${part}`;
        const found = await home.lstat(resolve(at));
        if (found === undefined) await home.makeDirectory(resolve(at), { mode: 0o700 });
        else if (found.kind !== 'directory') throw new Abandoned('a folder of the sessions place is a link or a file');
      }
    };
    const carry = async (from: string, workspace: string, session: string): Promise<void> => {
      const to = `${SESSIONS}/${workspace}/${session}`;
      if ((await home.lstat(resolve(to))) !== undefined) return;
      // Copied whole into a staging folder and only then renamed into place, so a name at `to` always means a COMPLETE session:
      // a copy that died half way leaves its staging folder, which the next launch discards and copies again.
      const stage = `${STAGING}/${workspace}.${session}`;
      if ((await home.lstat(resolve(stage))) !== undefined) {
        // The folder it sits in must be the literal path (a link on the way is refused); the leftover itself is never followed.
        const folder = resolve(STAGING);
        if ((await home.realPath(folder)) !== folder) throw new Abandoned('the staging folder is not the literal path');
        await home.remove(resolve(stage));
      }
      const files = await copySession(
        source,
        from,
        async (relative, bytes) => {
          const made = await home.publish(resolve(`${stage}/${relative}`), bytes, { exclusive: true, mode: 0o600 });
          if (made.outcome !== 'published') throw new Abandoned('a staged name was taken');
        },
        maxEntries,
      );
      // A session that holds no file leaves nothing staged and nothing to publish.
      if (files === 0) return;
      await folderBelow(`${SESSIONS}/${workspace}`);
      await home.rename(resolve(stage), resolve(to));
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
