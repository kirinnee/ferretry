import { FleetCatalogRefusal, type ExecutorCaller } from './catalog-service.ts';
import { configurationLanded } from './failed-apply.ts';
import type { FleetDocumentWrite } from '../provisioning.ts';
import { ConfigWriteConflict, ConfigWriteInvalid, type RuntimeConfigWriter } from './ports.ts';
import type { CloneConfigFiles } from './setup-service.ts';

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message.length > 0 ? error.message : String(error);

/** One settings file through `PUT /v1/config/file`'s semantics. Answers 1 when the write was held. */
export async function putConfigFile(
  write: {
    readonly path: string;
    readonly text: string;
    readonly etag: string;
    readonly put: CloneConfigFiles['write'];
  },
  mayLoosen: boolean,
): Promise<number> {
  try {
    return (await write.put(write.path, write.text, write.etag, mayLoosen)).outcome === 'pending' ? 1 : 0;
  } catch (error) {
    if (error instanceof ConfigWriteConflict) {
      throw new FleetCatalogRefusal(
        'fleet_change_stale',
        `${write.path} changed on this machine after it was reviewed; review it again`,
      );
    }
    if (error instanceof ConfigWriteInvalid) {
      throw new FleetCatalogRefusal(
        'fleet_change_refused',
        `${write.path} would not check on this machine, so it was not written: ${errorMessage(error)}`,
      );
    }
    throw error;
  }
}

/**
 * The import's settings files, one at a time through the owner's door. Answers how many were held for the owner.
 *
 * A request that has ended stops the apply BEFORE each write (`live()`). `landed` collects the files that really landed
 * (a held one did not), so a later failure can say they are on disk.
 */
export async function writeConfigFiles<Write extends { readonly path: string }>(
  writes: readonly Write[],
  writeOne: (write: Write) => Promise<number>,
  caller: ExecutorCaller | undefined,
  landed: string[],
): Promise<number> {
  let held = 0;
  for (const write of writes) {
    caller?.live?.();
    try {
      const waiting = await writeOne(write);
      held += waiting;
      if (waiting === 0) landed.push(write.path);
    } catch (error) {
      if (landed.length > 0 && error instanceof FleetCatalogRefusal) {
        throw new FleetCatalogRefusal(error.code, `${error.message}; ${configurationLanded(landed)}`);
      }
      throw error;
    }
  }
  return held;
}

/**
 * The configuration documents through the all-or-none config writer (read again afterwards, as every reader answers from the
 * last load), then the import record, but only when its bytes differ from what is on disk (under the fleet apply claim).
 */
export async function writeConfigOnly(
  deps: {
    readonly catalog: { readonly configWriter: RuntimeConfigWriter; document(fresh?: boolean): Promise<unknown> };
    readonly cloneBase: {
      update(path: string, change: (current: string | undefined) => string | undefined): Promise<boolean>;
    };
  },
  recordPath: string,
  documents: readonly FleetDocumentWrite[],
  caller: ExecutorCaller | undefined,
): Promise<void> {
  const configuration = documents.filter(document => document.path !== recordPath);
  if (configuration.length > 0) {
    caller?.live?.();
    try {
      await deps.catalog.configWriter.write(configuration);
    } finally {
      await deps.catalog.document(true).catch(() => undefined);
    }
  }
  for (const document of documents.filter(item => item.path === recordPath)) {
    caller?.live?.();
    await deps.cloneBase.update(recordPath, current => (current === document.content ? undefined : document.content));
  }
}

/**
 * Why an import again has nothing to add. `--only skills` also says the profiles it left alone, and why, then that nothing
 * else was imported; the plain words stay otherwise.
 */
export function nothingToAdd(
  existing: unknown,
  only: 'skills' | undefined,
  notes: readonly { readonly text: string; readonly leftAlone?: true }[],
): string {
  const left = only === undefined ? [] : notes.filter(note => note.leftAlone === true).map(note => note.text);
  if (existing === undefined) return 'Nothing was found to import.';
  return left.length === 0 ? 'Nothing new to import.' : `${left.join(' ')} Nothing else was imported.`;
}
