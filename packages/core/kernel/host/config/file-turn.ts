import { AsyncLocalStorage } from 'node:async_hooks';
import { secretReferenceNamesIn } from '@ferretry/std/secret-reference';
import type { ConfigFileDef, ConfigPort } from '../../contract/index.ts';

interface EffectiveFile {
  readonly evaluated: { readonly value?: unknown; readonly inEffect?: { readonly etag: string } | undefined };
}

/** One activation lane, with a copied read snapshot and names-only checks of every other effective config. */
export class ConfigFileTurns {
  #queue: Promise<unknown> = Promise.resolve();
  #reading = new AsyncLocalStorage<{ active: boolean }>();

  readonly serial = <T>(work: () => Promise<T>): Promise<T> => {
    if (this.#reading.getStore()?.active === true) throw new Error('cannot re-enter a config read turn');
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  };

  reader(
    own: (def: ConfigFileDef<any>) => void,
    files: () => ReadonlyMap<string, EffectiveFile>,
  ): NonNullable<ConfigPort['withFile']> {
    return async (def, work) => {
      own(def);
      return await this.serial(async () => {
        const current = files();
        const entry = current.get(def.file)?.evaluated;
        const elsewhere = new Set<string>();
        for (const [path, file] of current)
          if (path !== def.file) secretReferenceNamesIn(file.evaluated.value, elsewhere);
        const scope = { active: true };
        return await this.#reading.run(scope, async () => {
          try {
            return await work(structuredClone(entry?.value) as never, entry?.inEffect?.etag ?? 'absent', name =>
              elsewhere.has(name),
            );
          } finally {
            scope.active = false;
          }
        });
      });
    };
  }
}
