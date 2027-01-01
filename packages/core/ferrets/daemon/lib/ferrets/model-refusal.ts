import { RUNTIME_START_DEADLINE_MS } from '../../../contract/index.ts';
import type { RuntimeModelCatalog } from '../../../contract/view/runtime-control.ts';
import { served } from '../moves/served.ts';

/**
 * WHETHER A START MAY NAME THIS MODEL ON THIS RUNTIME. A model chosen for one provider must never be launched on another
 * (`glm-5.3` on a MiniMax login), so a start that names one the runtime does not serve is refused in a plain sentence, before
 * anything is written. The rule is `served`, the one a move asks too. Only a runtime whose LOGIN has a model catalogue fences
 * its models: a runtime with no login catalogue (a hand-made endpoint) and one that takes any typed id (`customIds`) refuse
 * nothing, because their lists are suggestions. Nothing here reads a host, a document or a plugin: the caller hands over the catalogue reader.
 */

/** What the runtime NAMED serves; `undefined` when it cannot say. */
export type ModelCatalogRead = (runtime: string) => Promise<RuntimeModelCatalog | undefined>;

/** The refusal sentence for `model` on `runtime`, or `undefined` when the catalogue serves it (or takes any id). */
function unservableSentence(catalog: RuntimeModelCatalog, runtime: string, model: string): string | undefined {
  if (catalog.catalog === undefined || catalog.catalog.customIds === true || served(catalog, model) !== undefined)
    return undefined;
  return `runtime ${runtime} does not serve ${model}. It serves: ${catalog.choices.map(entry => entry.value).join(', ')}. Pick one of those, or leave the model out to use its default.`;
}

/** A bound on how long an answer may take: the answer, or `late` when it has not settled in time. */
export type Deadline = <T>(answer: Promise<T>, late: T) => Promise<T>;

/** The deadline Runtimes' answers keep ({@link RUNTIME_START_DEADLINE_MS}), on a clock the caller owns; a late answer is dropped. */
export const deadlineOn =
  (after: (delayMs: number, fire: () => void) => () => void): Deadline =>
  async <T>(answer: Promise<T>, late: T): Promise<T> => {
    let cancel: () => void = () => {};
    const expired = new Promise<T>(resolve => {
      cancel = after(RUNTIME_START_DEADLINE_MS, () => {
        resolve(late);
      });
    });
    try {
      return await Promise.race([answer, expired]);
    } finally {
      cancel();
    }
  };

/** The model a start on `runtime` takes when it names none, as the catalogue marks it; `undefined` when it cannot say. */
export const startDefaultModel =
  (read: ModelCatalogRead, within: Deadline) =>
  async (runtime: string): Promise<string | undefined> =>
    (
      await within(
        read(runtime).catch(() => undefined),
        undefined,
      )
    )?.choices.find(choice => choice.isDefault === true)?.value;

/**
 * The refusal a start takes, from the catalogue reader. When the runtime cannot say what it serves (no reader, nothing
 * published, an unreadable or late answer) the start goes on as it always did: unlike a move, a start has no live
 * conversation to lose, so it does not fail closed.
 */
export const startModelRefusal =
  (read: ModelCatalogRead | undefined, within: Deadline) =>
  async (runtime: string | undefined, model: string | undefined): Promise<string | undefined> => {
    if (read === undefined || runtime === undefined || model === undefined) return undefined;
    const catalog = await within(
      read(runtime).catch(() => undefined),
      undefined,
    );
    return catalog === undefined ? undefined : unservableSentence(catalog, runtime, model);
  };
