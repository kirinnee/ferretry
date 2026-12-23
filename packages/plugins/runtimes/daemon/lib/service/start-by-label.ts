/**
 * A start that names a runtime by the name the owner gave it (`fy start --agent "GLM work"`): the label is read as a
 * runtime name only when no runtime has that STORED name (a stored name always wins), ignoring case. Nothing else about
 * the start changes, and a label nobody has (or two runtimes share, which a change refuses but a hand edit can make) is left
 * as typed so the answer's refusal names what the person typed.
 *
 * Pure apart from the list it is handed.
 */
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';

interface Listed {
  readonly id: string;
  readonly label?: string | undefined;
}

/** The stored name a typed name stands for: itself, or the one runtime whose label it is. */
export const storedNameOf =
  (list: () => Promise<readonly Listed[]>) =>
  async (name: string): Promise<string> => {
    const rows = await list().catch(() => undefined);
    if (rows === undefined || rows.some(row => row.id === name)) return name;
    const wanted = name.toLowerCase();
    const named = rows.filter(row => row.label?.toLowerCase() === wanted);
    return named.length === 1 ? (named[0] as Listed).id : name;
  };

export function startByLabel(source: RuntimeStartSource, list: () => Promise<readonly Listed[]>): RuntimeStartSource {
  const stored = storedNameOf(list);
  const catalog = source.catalog;
  return {
    ...source,
    resolve: async (runtime, harness, mode) => {
      const id = await stored(runtime);
      const answer = await source.resolve(id, harness, mode);
      return answer.ok && id !== runtime ? { ...answer, runtime: id } : answer;
    },
    ...(catalog === undefined ? {} : { catalog: async (runtime: string) => await catalog(await stored(runtime)) }),
  };
}
