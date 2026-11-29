import { join, relative } from 'node:path';
import type { FileIdentity, HostFs } from './adapters/node-fs.ts';
import type { IndexedPlace } from './fence-index.ts';

/** Identity history is add-only, including live places: a restart immediately after a move cannot forget them. */
export function departedStore(fs: HostFs, home: string) {
  const path = join(home, 'state/kernel/fence-departed.json');
  const limit = 262_144;
  const departedLimit = 65_536;
  const maxBytes = 64 * 1024 * 1024;
  let known: Map<string, IndexedPlace> | undefined;
  const closed = new Set<bigint>();
  let tail: Promise<unknown> = Promise.resolve();
  const save = async (): Promise<void> => {
    await fs.mkdirp(join(home, 'state/kernel'), 0o700);
    const folder = await fs.openDirectory(join(home, 'state/kernel'));
    try {
      await folder.chmod(0o700);
      const text = JSON.stringify({
        format: 1,
        places: [...(known?.values() ?? [])].map(place => [
          String(place.device),
          String(place.inode),
          String(place.birthNs ?? 0n),
          relative(home, place.path),
        ]),
        closed: [...closed].map(String),
      });
      if (Buffer.byteLength(text) > maxBytes) throw new Error();
      await fs.writeAtomic(path, text, 0o600);
      await folder.sync();
    } finally {
      await folder.close();
    }
  };
  const failure = (): Error =>
    Object.assign(
      new Error('Cannot read or preserve state/kernel/fence-departed.json; private openings are refused.'),
      { code: 'FENCE_DEPARTED' },
    );
  return {
    /** Only after a kernel deletion of this exact, last-linked object; an absent old path is never proof. */
    forget(identity: FileIdentity): Promise<void> {
      const run = tail.then(async () => {
        const key = `${identity.device}:${identity.inode}`;
        const before = known?.get(key);
        if (
          before === undefined ||
          (identity.kind !== 'directory' && identity.links > 1) ||
          (before.birthNs && identity.birthNs && before.birthNs !== identity.birthNs)
        )
          return;
        known?.delete(key);
        try {
          await save();
        } catch {
          known = undefined;
          throw failure();
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
    hold(
      places: readonly IndexedPlace[],
      declarations: readonly string[],
    ): Promise<{
      readonly departed: ReadonlyMap<string, IndexedPlace>;
      readonly closed: ReadonlySet<bigint>;
    }> {
      const run = tail.then(async () => {
        try {
          if (known === undefined) {
            const loaded = new Map<string, IndexedPlace>();
            const file = await fs.openRead(path).catch((error: unknown) => {
              if ((error as { code?: string }).code === 'ENOENT') return undefined;
              throw error;
            });
            if (file !== undefined) {
              try {
                if (file.identity.kind !== 'file' || file.identity.links !== 1 || file.identity.size > maxBytes)
                  throw new Error();
                const saved = JSON.parse(new TextDecoder().decode(await file.read(maxBytes + 1)));
                if (
                  saved.format !== 1 ||
                  !Array.isArray(saved.places) ||
                  saved.places.length > limit ||
                  !Array.isArray(saved.closed) ||
                  saved.closed.length > limit
                )
                  throw new Error();
                for (const value of saved.closed) {
                  if (typeof value !== 'string' || !/^\d+$/u.test(value)) throw new Error();
                  closed.add(BigInt(value));
                }
                for (const row of saved.places) {
                  if (
                    !Array.isArray(row) ||
                    row.length !== 4 ||
                    row.some(value => typeof value !== 'string') ||
                    !/^\d+$/u.test(row[0]) ||
                    !/^\d+$/u.test(row[1]) ||
                    !/^\d+$/u.test(row[2]) ||
                    row[3].startsWith('/') ||
                    row[3].split('/').some((part: string) => part === '..' || part === '.' || part === '') ||
                    row[3].includes('\0')
                  )
                    throw new Error();
                  const device = BigInt(row[0]),
                    inode = BigInt(row[1]),
                    birthNs = BigInt(row[2]);
                  const key = `${device}:${inode}`;
                  if (loaded.has(key)) throw new Error();
                  loaded.set(key, { key, device, inode, birthNs, path: join(home, row[3]) });
                }
              } finally {
                await file.close();
              }
            }
            known = loaded;
          }
          const matches = (pattern: string, path: string): boolean => {
            const wanted = pattern.split('/'),
              actual = relative(home, path).split('/');
            return wanted.slice(0, actual.length).every((part, at) => part === '*' || part === actual[at]);
          };
          const sameCollection = (before: string, now: string): boolean =>
            before === now || declarations.some(pattern => matches(pattern, before) && matches(pattern, now));
          let dirty = false;
          for (const place of places) {
            const previous = known.get(place.key);
            if (previous !== undefined && (!previous.birthNs || !place.birthNs || previous.birthNs === place.birthNs)) {
              if (previous.path !== place.path && sameCollection(previous.path, place.path)) {
                known.set(place.key, { ...previous, path: place.path });
                dirty = true;
              }
              continue;
            }
            if (closed.has(place.device)) continue;
            dirty = true;
            if (known.size >= limit && previous === undefined) closed.add(place.device);
            else known.set(place.key, place);
          }
          const live = new Map(places.map(place => [place.key, place]));
          const departed = new Map(
            [...known].filter(([key, before]) => {
              const now = live.get(key);
              return now === undefined || !sameCollection(before.path, now.path);
            }),
          );
          for (const [key, before] of departed) {
            if (departed.size <= departedLimit) break;
            // A bounded ledger can drop a key only by replacing it with a stronger, persisted device refusal.
            closed.add(before.device);
            departed.delete(key);
            known.delete(key);
            dirty = true;
          }
          if (dirty) await save();
          return { departed, closed: new Set(closed) };
        } catch {
          // Do not echo JSON, filesystem messages or any content. Retry the load/write on the next call.
          known = undefined;
          throw failure();
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
