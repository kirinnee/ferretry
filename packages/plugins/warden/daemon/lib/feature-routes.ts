import { composeFeatures, type ComposableFeature } from '@ferretry/kernel/manifest';
import type { RouteHandler } from '@ferretry/kernel/contract';

/** The subsystem owns these members; a feature must not silently replace them. */
export function composeWardenFeatures<Context, Port>(
  features: readonly ComposableFeature<Context, Port>[],
  context: Context,
) {
  return composeFeatures<Context, Port>(
    'warden',
    features.map(feature => ({
      id: feature.id,
      register: context => {
        const served = feature.register(context);
        for (const member of ['arm', 'routes'])
          if (served?.port !== undefined && Object.hasOwn(served.port, member))
            throw new Error(`warden: feature ${feature.id} cannot serve reserved port member ${member}`);
        return served;
      },
    })),
    context,
  );
}

/** Neither an existing route nor a feature route may win by declaration order. */
export function mergeWardenRoutes(
  base: Readonly<Record<string, RouteHandler>>,
  contributed: Readonly<Record<string, RouteHandler>>,
): Readonly<Record<string, RouteHandler>> {
  for (const key of Object.keys(contributed))
    if (Object.hasOwn(base, key)) throw new Error(`warden: both the subsystem and a feature serve route ${key}`);
  return { ...base, ...contributed };
}
