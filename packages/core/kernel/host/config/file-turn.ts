import { AsyncLocalStorage } from 'node:async_hooks';
import { secretReferenceNamesIn } from '@ferretry/std/secret-reference';
import type { ConfigFileDef, ConfigPort, VaultCleanupTurn } from '../../contract/index.ts';

interface EffectiveFile {
  readonly evaluated: { readonly value?: unknown; readonly inEffect?: { readonly etag: string } | undefined };
}

/** One activation lane. Plugin snapshots carry no information about another plugin's configuration. */
export class ConfigFileTurns {
  #queue: Promise<unknown> = Promise.resolve();
  #reading = new AsyncLocalStorage<{ active: boolean }>();

  readonly serial = <T>(work: () => Promise<T>): Promise<T> => {
    if (this.#reading.getStore()?.active === true) throw new Error('cannot re-enter a config read turn');
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  };

  async #read<T>(work: () => Promise<T>): Promise<T> {
    const scope = { active: true };
    return await this.#reading.run(scope, async () => {
      try {
        return await work();
      } finally {
        scope.active = false;
      }
    });
  }

  reader(
    own: (def: ConfigFileDef<any>) => void,
    files: () => ReadonlyMap<string, EffectiveFile>,
  ): NonNullable<ConfigPort['withFile']> {
    return async (def, work) => {
      own(def);
      return await this.serial(
        async () =>
          await this.#read(async () => {
            const entry = files().get(def.file)?.evaluated;
            return await work(structuredClone(entry?.value) as never, entry?.inEffect?.etag ?? 'absent');
          }),
      );
    };
  }

  /** Host installs this on Vault alone. A check is for one captured name, during one awaited core callback only. */
  cleanup(files: () => ReadonlyMap<string, EffectiveFile>): VaultCleanupTurn {
    return {
      run: async (name, work) => {
        const pinned = async () => {
          let live = true;
          try {
            return await work(() => {
              if (!live) throw new Error('the Vault cleanup turn has ended');
              const names = new Set<string>();
              for (const file of files().values()) secretReferenceNamesIn(file.evaluated.value, names);
              return names.has(name);
            });
          } finally {
            live = false;
          }
        };
        // A Proxies read turn already owns activation; core cleanup may reuse that pin, never queue behind itself.
        return this.#reading.getStore()?.active === true
          ? await pinned()
          : await this.serial(async () => await this.#read(pinned));
      },
    };
  }
}
