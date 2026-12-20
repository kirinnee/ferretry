import type { RouteHandler } from '@ferretry/kernel/contract';

/** A feature adds its routes to the host's registry while it registers; a second feature serving the same route fails the build. */
export function contributeRoutes(
  into: Record<string, RouteHandler> | undefined,
  routes: Readonly<Record<string, RouteHandler>>,
): void {
  if (into === undefined) return;
  for (const [key, handler] of Object.entries(routes)) {
    if (Object.hasOwn(into, key)) throw new Error(`warden: two features serve route ${key}`);
    into[key] = handler;
  }
}

/** Neither an existing route nor a feature route may win by declaration order. */
export function mergeWardenRoutes<
  Base extends Readonly<Record<string, RouteHandler>>,
  Added extends Readonly<Record<string, RouteHandler>>,
  const Required extends readonly string[] = [],
>(
  base: Base,
  contributed: Added,
  required?: Required,
): Base & Added & Readonly<Record<Required[number], RouteHandler>> {
  for (const key of Object.keys(contributed))
    if (Object.hasOwn(base, key)) throw new Error(`warden: both the subsystem and a feature serve route ${key}`);
  for (const key of required ?? [])
    if (!Object.hasOwn(contributed, key) || typeof contributed[key] !== 'function')
      throw new Error(`warden: no feature serves required route ${key}`);
  return { ...base, ...contributed } as Base & Added & Readonly<Record<Required[number], RouteHandler>>;
}
