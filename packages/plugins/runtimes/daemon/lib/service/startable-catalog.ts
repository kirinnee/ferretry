/**
 * One fact decides whether a runtime can start: what a start asks (`RuntimesApi.resolve`). The catalogue's own `launch`
 * is made from the files and the tools; this reads each runtime it calls ready through the same question a start asks,
 * and shows the start's own sentence for any that would be refused. So the list, `fy runtimes` and every picker can never
 * call a runtime "ready" that a start then says "does not exist".
 *
 * Pure apart from the two reads it is handed.
 */
import { RuntimeIdSchema, type RuntimeCatalog, type RuntimesApi } from '../../../contract/index.ts';

export async function startableCatalog(
  catalog: RuntimeCatalog,
  api: Pick<RuntimesApi, 'list' | 'resolve'>,
): Promise<RuntimeCatalog> {
  if (catalog.runtimes.every(runtime => !runtime.launch.available)) return catalog;
  const live = new Map((await api.list()).map(summary => [summary.id as string, summary.launch]));
  const runtimes = await Promise.all(
    catalog.runtimes.map(async runtime => {
      if (!runtime.launch.available) return runtime;
      const known = live.get(runtime.name);
      if (known?.available === true) return runtime;
      if (known !== undefined) return { ...runtime, launch: { available: false as const, reason: known.reason } };
      const id = RuntimeIdSchema.safeParse(runtime.name);
      const asked = id.success ? await api.resolve(id.data) : undefined;
      return asked?.ok === true
        ? runtime
        : {
            ...runtime,
            launch: {
              available: false as const,
              reason: asked?.sentence ?? `no runtime ${runtime.name} exists on this machine`,
            },
          };
    }),
  );
  return { ...catalog, runtimes };
}
