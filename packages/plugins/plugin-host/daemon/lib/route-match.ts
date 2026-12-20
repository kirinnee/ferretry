import type { AddedRoute } from './manifest.ts';

/**
 * Which of an added plugin's declared routes a request is for. The kernel's catch-all hands every `/v1/<id>/…` call to
 * Plugin Host; only a call that matches a route the APPROVED manifest declared is sent on, so a plugin cannot answer a
 * path it did not declare. Matching follows the kernel's router: literal segments, `:name` captures that must be
 * non-empty, and one trailing `*name` that takes the rest.
 */
function matches(pattern: string, path: string): boolean {
  const want = pattern.split('/').slice(1);
  const got = path.split('/').slice(1);
  for (let index = 0; index < want.length; index += 1) {
    const part = want[index] as string;
    if (part.startsWith('*')) return true;
    const actual = got[index];
    if (actual === undefined) return false;
    if (part.startsWith(':')) {
      if (actual === '') return false;
    } else if (part !== actual) return false;
  }
  return got.length === want.length;
}

export function matchRoute(routes: readonly AddedRoute[], method: string, path: string): AddedRoute | undefined {
  const verb = method.toUpperCase();
  return routes.find(route => route.method === verb && matches(route.path, path));
}
