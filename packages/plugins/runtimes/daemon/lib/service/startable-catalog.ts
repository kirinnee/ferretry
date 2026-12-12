/**
 * One fact decides whether a runtime can start: what a start asks (`RuntimesApi.resolve`). The catalogue's own `launch`
 * is made from the files and the tools; this asks that same question for EVERY runtime it calls ready — one a runtime
 * file pins to a harness included, whose login may still refuse that harness — and shows the start's own sentence for
 * any that would be refused. So the list, `fy runtimes` and every picker can never call a runtime "ready" that a start
 * then refuses.
 *
 * Pure apart from the read it is handed.
 */
import { RuntimeIdSchema, type RuntimeCatalog, type RuntimesApi } from '../../../contract/index.ts';

export async function startableCatalog(
  catalog: RuntimeCatalog,
  api: Pick<RuntimesApi, 'resolve'>,
): Promise<RuntimeCatalog> {
  if (catalog.runtimes.every(runtime => !runtime.launch.available)) return catalog;
  const runtimes = await Promise.all(
    catalog.runtimes.map(async runtime => {
      if (!runtime.launch.available) return runtime;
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
