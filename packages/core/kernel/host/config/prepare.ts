/** Bounded resource preparation. Values remain staged until every subscriber settles or its deadline expires. */
import type { Clock, ConfigFileDef, ConfigPreparation, Log } from '../../contract/index.ts';
import { milliseconds } from '@ferretry/std';

export interface PreparationRun {
  change(values: ReadonlyMap<ConfigFileDef<any>, unknown>): Promise<void> | undefined;
  end(): void;
}

export class ConfigPreparations {
  readonly #entries = new Set<{ def: ConfigFileDef<any>; hooks: ConfigPreparation<any> }>();
  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly log: Log,
  ) {}

  subscribe<Shape>(def: ConfigFileDef<Shape>, hooks: ConfigPreparation<Shape>): () => void {
    const entry = { def, hooks };
    this.#entries.add(entry);
    return () => void this.#entries.delete(entry);
  }

  begin(): PreparationRun {
    const entries = [...this.#entries];
    const call = (run: () => void): void => {
      try {
        run();
      } catch {
        this.log.warn('config: a preparation callback failed');
      }
    };
    for (const { hooks } of entries) call(() => hooks.begin());
    let ended = false;
    return {
      change: values => {
        const changed = entries.filter(entry => values.has(entry.def));
        if (changed.length === 0) return undefined;
        return Promise.all(
          changed.map(
            ({ def, hooks }) =>
              new Promise<void>(resolve => {
                let done = false;
                const finish = (reason?: 'timeout' | 'failed'): void => {
                  if (done) return;
                  done = true;
                  cancel();
                  if (reason !== undefined) call(() => hooks.unconfirmed(structuredClone(values.get(def)), reason));
                  resolve();
                };
                const cancel = this.clock.after(milliseconds(2_000), () => finish('timeout'));
                try {
                  Promise.resolve(hooks.change(structuredClone(values.get(def)))).then(
                    () => finish(),
                    () => finish('failed'),
                  );
                } catch {
                  finish('failed');
                }
              }),
          ),
        ).then(() => undefined);
      },
      end: () => {
        if (ended) return;
        ended = true;
        for (const { hooks } of entries) call(() => hooks.end());
      },
    };
  }
}
