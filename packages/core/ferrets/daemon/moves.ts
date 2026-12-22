import type { ApiRoute as KernelRoute, RouteHandler } from '@ferretry/kernel/contract';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type manifest from '../manifest.ts';
import { type SessionMoveNeeds, type SessionMoveProvides, sessionMoveModule } from './modules/session-move.ts';

/** The routes this unit serves, exactly as `manifest.ts` declares them. */
export const MOVE_ROUTE_KEYS = [
  'GET /v1/ferrets/:ferretId/relaunch-settings',
  'POST /v1/ferrets/:ferretId/conversion-preview',
  'POST /v1/ferrets/:ferretId/move',
  'POST /v1/ferrets/:ferretId/move/ask-to-stop-jobs',
] as const;
type MoveRouteKey = (typeof MOVE_ROUTE_KEYS)[number];

/** What `buildMoves` is built from: each module's needs, less what this file composes itself. */
export interface MovesDeps {
  readonly move: SessionMoveNeeds;
}

export interface BuiltMoves {
  /** One handler per route key, for Ferrets' `routes` section. */
  readonly routes: { readonly [K in MoveRouteKey]: RouteHandler };
  /** The mover: the restart service and the Warden's auto-move take it (today's `sessionMigrate.provides`). */
  readonly move: SessionMoveProvides;
}

/** Today's mounted routes, keyed the way the manifest names them; a missing or extra route is a wiring fault. */
function keyed(routes: readonly { readonly method: string; readonly path: string; readonly handle: unknown }[]): {
  readonly [K in MoveRouteKey]: RouteHandler;
} {
  const out = new Map<string, RouteHandler>();
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    if (!(MOVE_ROUTE_KEYS as readonly string[]).includes(key)) throw new Error(`moves: undeclared route ${key}`);
    if (out.has(key)) throw new Error(`moves: route ${key} built twice`);
    // Today's handler takes today's `RouteContext`, which Gate's `CallStanding` merges into the kernel's `CallContext`
    // field for field (spine D7), so it is the kernel's handler without a wrapper.
    out.set(key, (route as KernelRoute).handle);
  }
  for (const key of MOVE_ROUTE_KEYS) if (!out.has(key)) throw new Error(`moves: route ${key} was not built`);
  return Object.fromEntries(out) as { readonly [K in MoveRouteKey]: RouteHandler };
}

export function buildMoves(ctx: DaemonContext<typeof manifest>, deps: MovesDeps): BuiltMoves {
  // Today's module lifecycle, over the kernel's: a release runs when the daemon stops. Neither module
  // registers one today; it is handed on so a module that does keeps today's shape.
  const lifecycle = {
    onRelease: (_label: string, release: () => void | Promise<void>) => ctx.kernel.lifecycle.onStop(release),
    releasing: () => ctx.kernel.lifecycle.stopping(),
  };
  const move = sessionMoveModule.build(deps.move, undefined, lifecycle);
  return {
    routes: keyed(move.contributes.routes ?? []),
    move: move.provides,
  };
}
